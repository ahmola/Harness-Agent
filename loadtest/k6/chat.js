// LLM 채팅 부하 테스트
// - Hermes는 스트리밍 중 실패해도 HTTP 200을 반환하고, 실패는 본문의 finish_reason: "error"로만 알림
//   → 상태 코드뿐 아니라 본문까지 검사해야 실패율이 정확함
// - k6는 응답을 끝까지 받은 뒤 처리하므로 청크별 도착 시간을 알 수 없음
//   → 요청 1건의 TTFT·생성 속도는 smoke 점검(docker compose run --rm smoke)으로 측정
//   → k6는 동시 사용자에 따른 응답 시간(대기 포함)과 시스템 전체 처리량을 측정
// - Hermes는 같은 세션(X-Hermes-Session-Id)의 요청을 한 번에 하나씩 처리함
//   → 일반 사용자는 요청마다 새 세션을 씀. 같은 세션으로 겹쳐 보내는 상황은 resubmit 시나리오에서 따로 재현
// - TARGET=gateway : k6 → Gateway → Hermes → Ollama (기본, 실제 서비스 경로)
//   TARGET=hermes  : k6 → Hermes → Ollama
//   TARGET=ollama  : k6 → Ollama (기준선, 하네스 오버헤드 비교용)
//
// 시나리오 (SCENARIO, .env의 LOADTEST_SCENARIO)
//   basic    : 사용자를 1명 → 5명 → 10명으로 늘림. 대기열이 생기는 지점과 처리량 한계 확인
//   resubmit : 일반 사용자 + 답변을 기다리는 중 같은 세션으로 다시 보내는 사용자 (중복 클릭, 새로고침)
//   hog      : 일반 사용자 + 요청을 동시에 여러 개 보내는 사용자 (여러 탭, 스크립트)
//   resubmit·hog는 일반 사용자의 응답 시간·타임아웃이 얼마나 나빠지는지를 user_type 태그로 나눠 봄
//
// 타임아웃 (하드웨어가 바뀌어도 같은 의미가 되도록 상대값)
//   타임아웃 = 기준 응답 시간 × LOADTEST_TIMEOUT_FACTOR
//   기준 응답 시간 = 대기열이 없을 때 요청 1건에 걸리는 시간. LOADTEST_BASELINE_SECONDS가 비어 있으면 시작 전에 측정
//   타임아웃 안에 끝난 성공 요청 = 굿풋(llm_success). 처리량은 같아도 굿풋은 부하 조절로 달라짐
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { setTimeout } from 'k6/timers';
import { Trend, Counter } from 'k6/metrics';

const TARGET = __ENV.TARGET || 'gateway';
const MODEL = __ENV.MODEL || 'harness-chat';             // Hermes와 같은 모델·설정 (llm/serving/Modelfile)
const SCENARIO = __ENV.SCENARIO || 'basic';
const TIMEOUT_FACTOR = Number(__ENV.LOADTEST_TIMEOUT_FACTOR || 3);
const BASELINE_FIXED = Number(__ENV.LOADTEST_BASELINE_SECONDS || 0);   // 0 또는 비어 있으면 측정
const USERS = Number(__ENV.LOADTEST_USERS || 3);                       // resubmit·hog의 일반 사용자 수
const DURATION = __ENV.LOADTEST_DURATION || '5m';                      // resubmit·hog의 실행 시간
const HOG_PARALLEL = Number(__ENV.LOADTEST_HOG_PARALLEL || 4);         // hog 사용자가 동시에 보내는 요청 수
const RESUBMIT_DELAY = Number(__ENV.LOADTEST_RESUBMIT_DELAY || 3);     // 첫 요청 후 다시 보낼 때까지(초)

const RUN_ID = Date.now();                               // 실행마다 달라서 이전 테스트의 세션과 겹치지 않음

const ENDPOINTS = {
  gateway: {
    url: 'http://gateway:8080/v1/chat/completions',
    model: 'hermes-agent',
    headers: { Authorization: `Bearer ${__ENV.GATEWAY_API_KEY}` },
  },
  hermes: {
    url: 'http://hermes:8642/v1/chat/completions',
    model: 'hermes-agent',
    headers: { Authorization: `Bearer ${__ENV.HERMES_API_KEY}` },
  },
  ollama: {
    url: 'http://ollama:11434/v1/chat/completions',
    model: MODEL,
    headers: {},
  },
};

// 채팅 요청만 집계 (시작 전 인증 확인·기준 측정 요청은 제외)
//   요청 1건은 다음 중 하나로 끝남: 성공 / 실패 / 타임아웃 / 거절
const llmRequests = new Counter('llm_requests');                 // 응답을 끝까지 받은 요청 (성공 + 실패)
const llmSuccess = new Counter('llm_success');                   // 성공 = 굿풋. 타임아웃 안에 정상 응답
const llmErrors = new Counter('llm_errors');                     // 실패 (HTTP 오류 + 스트림 안의 실패)
const llmTimeouts = new Counter('llm_timeouts');                 // 타임아웃: 사용자가 기다리다 포기 (k6가 연결을 끊음)
const llmRejected = new Counter('llm_rejected');                 // 게이트웨이의 동시 요청 제한으로 거절(503)
const llmDuration = new Trend('llm_duration', true);             // 요청 → 응답 완료 (대기열 대기 포함). 성공만
const llmTtfb = new Trend('llm_ttfb', true);                     // 첫 바이트. Ollama 직접일 때만 기록 (≈ 대기 + TTFT)
const promptTokens = new Counter('llm_prompt_tokens');           // 입력 토큰 (응답의 usage)
const completionTokens = new Counter('llm_completion_tokens');   // 출력 토큰 (응답의 usage) → 초당 값 = 시스템 처리량

// 사용자 수를 줄이거나 테스트를 끝낼 때, 대기열에 있던 요청이 끝날 때까지 기다림
// (기본 30초면 대기 중이던 요청이 "interrupted"로 버려지고 성공률에서도 빠져 결과가 좋아 보임)
const GRACE = { gracefulStop: '10m' };

const SCENARIOS = {
  basic: {
    basic: {
      executor: 'ramping-vus',
      startVUs: 1,                                       // 0에서 시작하면 첫 단계 1분 동안 사용자가 0명으로 비어 있음
      stages: [
        { duration: '1m', target: 1 },
        { duration: '2m', target: 5 },
        { duration: '2m', target: 10 },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '10m',
      ...GRACE,
      exec: 'normalUser',
    },
  },
  resubmit: {
    normal: { executor: 'constant-vus', vus: USERS, duration: DURATION, exec: 'normalUser', ...GRACE },
    resubmit: { executor: 'constant-vus', vus: 1, duration: DURATION, exec: 'resubmitUser', ...GRACE },
  },
  hog: {
    normal: { executor: 'constant-vus', vus: USERS, duration: DURATION, exec: 'normalUser', ...GRACE },
    hog: { executor: 'constant-vus', vus: 1, duration: DURATION, exec: 'hogUser', ...GRACE },
  },
};
if (!SCENARIOS[SCENARIO]) throw new Error(`알 수 없는 SCENARIO: ${SCENARIO} (basic | resubmit | hog)`);

// 사용자 유형별 결과를 요약에 따로 표시 (k6는 기준(threshold)을 건 태그별 지표만 요약에 나눠 보여줌)
//   기준값은 항상 통과하는 조건이라 결과 판정에는 영향 없음
const USER_TYPES = { basic: ['normal'], resubmit: ['normal', 'resubmit', 'resubmit_dup'], hog: ['normal', 'hog'] };
const perUserType = {};
for (const t of USER_TYPES[SCENARIO] || []) {
  perUserType[`llm_success{user_type:${t}}`] = ['count>=0'];
  perUserType[`llm_timeouts{user_type:${t}}`] = ['count>=0'];
  perUserType[`llm_duration{user_type:${t}}`] = ['max>=0'];
}

export const options = {
  scenarios: SCENARIOS[SCENARIO],
  thresholds: {
    // 응답을 받은 요청 중 본문 검사까지 통과한 비율. 타임아웃·거절은 부하 실험에서 의도한 결과라 여기서 빠짐
    checks: ['rate>0.95'],
    ...perUserType,
  },
  tags: { target: TARGET, test_scenario: SCENARIO },
};

// 질문 목록: prompts.json (모두 30자, 같은 형식)
// 고유 질문 사이사이에 반복 질문을 3번씩 연달아 끼워 넣음 → 프롬프트 캐시 확인용
//   예: u0 u1 u2 R1 R1 R1 u3 ... u17 R2 R2 R2 u18 ... u32 R3 R3 R3 u33 ...
const PROMPT_FILE = JSON.parse(open('./prompts.json'));
const PROMPTS = (() => {
  const { unique, repeat } = PROMPT_FILE;
  const insertAfter = [2, 17, 32];                       // 첫 반복은 사용자 1명 구간에 들어가도록 앞쪽에
  const seq = [];
  unique.forEach((q, i) => {
    seq.push(q);
    const k = insertAfter.indexOf(i);
    if (k >= 0) seq.push(repeat[k], repeat[k], repeat[k]);
  });
  return seq;
})();

function chatBody(prompt) {
  return JSON.stringify({
    model: ENDPOINTS[TARGET].model,
    stream: true,
    stream_options: { include_usage: true },             // Ollama도 마지막 청크에 토큰 수를 보내도록
    // max_tokens를 보내지 않음: 실제 서비스처럼 모델이 원래 길이대로 답하게 함
    messages: [{ role: 'user', content: prompt }],
  });
}

// 시나리오 전체 순번으로 고름: 사용자마다 다른 질문을 받음
//   (사용자별 반복 횟수(__ITER)로 고르면 모든 사용자가 같은 순서로 같은 질문을 보내 서로 겹침)
//   resubmit·hog 사용자는 목록 중간부터 골라 일반 사용자와 겹치지 않게 함. hog는 한 번에 여러 개를 씀
function nextPrompt(k = 0) {
  const name = exec.scenario.name;
  const offset = name === 'resubmit' || name === 'hog' ? Math.floor(PROMPTS.length / 2) : 0;
  const stride = name === 'hog' ? HOG_PARALLEL : 1;
  return PROMPTS[(offset + exec.scenario.iterationInTest * stride + k) % PROMPTS.length];
}

function params(sessionId, userId, userType, timeoutSec) {
  const headers = { 'Content-Type': 'application/json', ...ENDPOINTS[TARGET].headers };
  if (TARGET !== 'ollama') headers['X-Hermes-Session-Id'] = sessionId;   // 게이트웨이는 그대로 Hermes로 전달
  headers['X-User-Id'] = userId;                         // 지금은 아무도 쓰지 않음. 사용자별 제어를 할 계층이 쓸 자리
  return { headers, timeout: `${timeoutSec}s`, tags: { name: 'chat', user_type: userType } };
}

function newSession(tag) {
  return `k6-${RUN_ID}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${tag}`;
}

// 응답 1건을 분류하고 지표에 기록. 거절이면 true (호출한 쪽이 Retry-After만큼 쉼)
function record(res, userType) {
  const tags = { user_type: userType };
  if (res.error_code === 1050) {                         // k6 요청 타임아웃
    llmTimeouts.add(1, tags);
    return false;
  }
  if (TARGET === 'gateway' && res.status === 503) {      // 동시 요청 제한(GATEWAY_MAX_CONCURRENT)
    llmRejected.add(1, tags);
    return true;
  }
  llmRequests.add(1, tags);
  const ok = check(res, {
    'status 200': (r) => r.status === 200,
    'no stream error': (r) => !/"finish_reason":\s*"error"/.test(r.body || ''),
  }, tags);
  if (!ok) {
    llmErrors.add(1, tags);
    return false;
  }
  llmSuccess.add(1, tags);
  llmDuration.add(res.timings.duration, tags);
  // Hermes는 답을 시작하기 전에 빈 첫 청크를 즉시 보내므로 첫 바이트 시간이 의미 없음 → Ollama 직접일 때만 기록
  if (TARGET === 'ollama') llmTtfb.add(res.timings.waiting, tags);
  const usage = lastUsage(res.body || '');
  if (usage) {
    promptTokens.add(usage.prompt_tokens || 0, tags);
    completionTokens.add(usage.completion_tokens || 0, tags);
  }
  return false;
}

// 스트림 마지막 청크의 usage에서 토큰 수 추출
function lastUsage(body) {
  const matches = body.match(/"usage":\s*\{[^}]*\}/g);
  if (!matches) return null;
  try {
    return JSON.parse(`{${matches[matches.length - 1]}}`).usage;
  } catch (e) {
    return null;
  }
}

// 시작 전 한 번
//   1) 대상에 연결·인증이 되는지 확인. 실패하면 부하를 걸지 않고 바로 중단
//      (인증 실패 상태로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내고, 결과도 의미가 없음)
//   2) 기준 응답 시간 측정: 사용자 1명이 대기열 없이 요청 3건을 차례로 보낸 중간값
//      모델을 미리 띄우는 역할도 함 (첫 요청에 모델 로딩 시간이 섞이지 않게)
export function setup() {
  const ep = ENDPOINTS[TARGET];
  const modelsUrl = ep.url.replace('/chat/completions', '/models');
  const res = http.get(modelsUrl, { headers: ep.headers, tags: { name: 'preflight' } });
  if (res.status === 401 && TARGET === 'gateway') {
    exec.test.abort('gateway 인증 실패(401). .env의 GATEWAY_API_KEY와 게이트웨이 컨테이너의 키가 다름 ' +
      '→ docker compose up -d --force-recreate gateway');
  }
  if (res.status === 401) {
    exec.test.abort(
      `${TARGET} 인증 실패(401). Hermes는 데이터 폴더의 .env(/opt/data/.env)에 있는 API_SERVER_KEY를 ` +
      `compose 환경 변수보다 우선함 → 그 줄을 지우고 hermes 재시작 (README 트러블슈팅 참고)`);
  }
  if (res.status !== 200) {
    exec.test.abort(`${TARGET} 연결 실패: ${modelsUrl} → status ${res.status}`);
  }

  const calibrate = (prompt, i) => {
    const r = http.post(ep.url, chatBody(prompt), {
      ...params(`k6-${RUN_ID}-baseline-${i}`, 'baseline', 'baseline', 600),
      tags: { name: 'baseline' },
    });
    if (r.status !== 200 || /"finish_reason":\s*"error"/.test(r.body || '')) {
      exec.test.abort(`기준 응답 시간 측정 실패: status ${r.status} ${String(r.body).slice(0, 200)}`);
    }
    return r.timings.duration / 1000;
  };

  let baseline = BASELINE_FIXED;
  if (baseline > 0) {
    calibrate(PROMPT_FILE.baseline[0], 0);               // 모델만 미리 띄움
    console.log(`기준 응답 시간: ${baseline}초 (LOADTEST_BASELINE_SECONDS로 고정)`);
  } else {
    const times = PROMPT_FILE.baseline.map(calibrate).sort((a, b) => a - b);
    baseline = Math.round(times[1] * 10) / 10;
    console.log(`기준 응답 시간: ${baseline}초 (측정값 ${times.map((t) => t.toFixed(1)).join(', ')}초의 중간값)`);
  }
  const timeout = Math.round(baseline * TIMEOUT_FACTOR);
  console.log(`타임아웃: ${timeout}초 (= ${baseline}초 × ${TIMEOUT_FACTOR}) | 시나리오: ${SCENARIO}`);
  return { timeout, baseline };
}

// 일반 사용자: 새 대화에서 질문 1개를 보내고 답을 기다림
export function normalUser(data) {
  const res = http.post(ENDPOINTS[TARGET].url, chatBody(nextPrompt()),
    params(newSession('n'), `user-${exec.vu.idInTest}`, 'normal', data.timeout));
  sleep(record(res, 'normal') ? 5 : 1);                 // 거절되면 게이트웨이가 알려준 시간(Retry-After 5초)만큼 쉼
}

// 다시 보내는 사용자: 답변을 기다리던 중 같은 세션으로 같은 질문을 한 번 더 보냄
//   Hermes는 같은 세션의 요청을 차례로 처리하므로, 두 번째 요청은 첫 번째가 끝난 뒤 답을 한 번 더 생성함
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function resubmitUser(data) {
  const session = newSession('r');
  const body = chatBody(nextPrompt());
  const p = params(session, `user-${exec.vu.idInTest}`, 'resubmit', data.timeout);
  const first = http.asyncRequest('POST', ENDPOINTS[TARGET].url, body, p);
  await wait(RESUBMIT_DELAY * 1000);
  const second = http.asyncRequest('POST', ENDPOINTS[TARGET].url, body,
    { ...p, tags: { ...p.tags, user_type: 'resubmit_dup' } });
  const results = await Promise.all([first, second]);
  const rejected = [record(results[0], 'resubmit'), record(results[1], 'resubmit_dup')].some(Boolean);
  sleep(rejected ? 5 : 1);
}

// 몰아 보내는 사용자: 서로 다른 대화 여러 개를 동시에 보내고 모두 끝날 때까지 기다림
export function hogUser(data) {
  const user = `hog-${exec.vu.idInTest}`;
  const reqs = [];
  for (let i = 0; i < HOG_PARALLEL; i++) {
    reqs.push(['POST', ENDPOINTS[TARGET].url, chatBody(nextPrompt(i)),
      params(newSession(`h${i}`), user, 'hog', data.timeout)]);
  }
  const rejected = http.batch(reqs).map((r) => record(r, 'hog')).some(Boolean);
  sleep(rejected ? 5 : 1);
}
