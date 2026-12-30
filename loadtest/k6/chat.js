// LLM 채팅 부하 테스트
// - Hermes는 스트리밍 중 실패해도 HTTP 200을 반환하고, 실패는 본문의 finish_reason: "error"로만 알림
//   → 상태 코드뿐 아니라 본문까지 검사해야 실패율이 정확함
// - k6는 응답을 끝까지 받은 뒤 처리하므로 청크별 도착 시간을 알 수 없음
//   → 요청 1건의 TTFT·생성 속도는 smoke 점검(docker compose run --rm smoke)이나 게이트웨이에서 측정
//   → k6는 동시 사용자에 따른 응답 시간(대기 포함)과 시스템 전체 처리량을 측정
// - Hermes는 세션 ID를 질문 내용으로 만들고, 같은 세션의 요청은 한 번에 하나씩 처리함
//   → 여러 사용자가 같은 질문을 보내면 한 줄로 서서 응답 시간이 부풀려짐
//   → 실제 서비스처럼 요청마다 별도 대화가 되도록 고유한 X-Hermes-Session-Id를 보냄
// - TARGET=hermes : k6 → Hermes → Ollama   (Harness 포함)
//   TARGET=ollama : k6 → Ollama             (기준선, Hermes 오버헤드 비교용)
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const TARGET = __ENV.TARGET || 'gateway';
const MODEL = __ENV.MODEL || 'harness-chat';             // Hermes와 같은 모델·설정 (llm/serving/Modelfile)

const RUN_ID = Date.now();                               // 실행마다 달라서 이전 테스트의 세션과 겹치지 않음

const ENDPOINTS = {
  gateway: {                                             // 기본: 게이트웨이 → Hermes → Ollama (실제 서비스 경로)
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

// 채팅 요청만 집계 (시작 전 인증 확인 요청은 제외)
const llmRequests = new Counter('llm_requests');                 // 완료된 채팅 요청 수
const llmErrors = new Counter('llm_errors');                     // 실패 (HTTP 오류 + 스트림 안의 실패)
const llmRejected = new Counter('llm_rejected');                 // 게이트웨이의 동시 요청 제한으로 거절(503)된 요청 (실패와 따로 셈)
const llmDuration = new Trend('llm_duration', true);             // 요청 → 응답 완료 (대기열 대기 포함)
const llmTtfb = new Trend('llm_ttfb', true);                     // 첫 바이트. Ollama 직접일 때만 기록 (≈ 대기 + TTFT)
const promptTokens = new Counter('llm_prompt_tokens');           // 입력 토큰 (응답의 usage)
const completionTokens = new Counter('llm_completion_tokens');   // 출력 토큰 (응답의 usage) → 초당 값 = 시스템 처리량

// 동시 사용자를 단계적으로 늘려 병목 지점을 찾음
export const options = {
  scenarios: {
    chat: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 1 },
        { duration: '2m', target: 5 },
        { duration: '2m', target: 10 },
        { duration: '1m', target: 0 },
      ],
      // 사용자 수를 줄이거나 테스트를 끝낼 때, 대기열에 있던 요청이 끝날 때까지 기다림
      // (기본 30초면 대기 중이던 요청이 "interrupted"로 버려지고 성공률에서도 빠져 결과가 좋아 보임)
      gracefulRampDown: '10m',
      gracefulStop: '10m',
    },
  },
  thresholds: {
    checks: ['rate>0.95'],                                       // 본문 검사까지 포함한 성공률 95% 이상
  },
  tags: { target: TARGET },
};

// 질문 목록: prompts.json (모두 30자, 같은 형식)
// 고유 질문 사이사이에 반복 질문을 3번씩 연달아 끼워 넣음 → 프롬프트 캐시 확인용
//   예: u0 u1 u2 R1 R1 R1 u3 ... u17 R2 R2 R2 u18 ... u32 R3 R3 R3 u33 ...
const PROMPTS = (() => {
  const { unique, repeat } = JSON.parse(open('./prompts.json'));
  const insertAfter = [2, 17, 32];                       // 첫 반복은 사용자 1명 구간에 들어가도록 앞쪽에
  const seq = [];
  unique.forEach((q, i) => {
    seq.push(q);
    const k = insertAfter.indexOf(i);
    if (k >= 0) seq.push(repeat[k], repeat[k], repeat[k]);
  });
  return seq;
})();

// 시작 전 한 번: 대상에 연결·인증이 되는지 확인. 실패하면 부하를 걸지 않고 바로 중단
// (인증 실패 상태로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내고, 결과도 의미가 없음)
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

// 요청마다 새 대화 (Hermes만 해당). 예: k6-1798469487123-3-12
function sessionHeader() {
  if (TARGET === 'ollama') return {};                    // 게이트웨이는 헤더를 Hermes로 그대로 전달
  return { 'X-Hermes-Session-Id': `k6-${RUN_ID}-${exec.vu.idInTest}-${exec.vu.iterationInScenario}` };
}

export default function () {
  const ep = ENDPOINTS[TARGET];
  const body = JSON.stringify({
    model: ep.model,
    stream: true,
    stream_options: { include_usage: true },             // Ollama도 마지막 청크에 토큰 수를 보내도록
    // max_tokens를 보내지 않음: 실제 서비스처럼 모델이 원래 길이대로 답하게 함
    // (응답 길이가 요청마다 달라지므로 실험 비교는 전체 시간보다 출력 토큰 처리량으로 함)
    // 테스트 전체 순번으로 고름: 사용자마다 다른 질문을 받음
    // (사용자별 반복 횟수(__ITER)로 고르면 모든 사용자가 같은 순서로 같은 질문을 보내 서로 겹침)
    messages: [{ role: 'user', content: PROMPTS[exec.scenario.iterationInTest % PROMPTS.length] }],
  });

  const res = http.post(ep.url, body, {
    headers: { 'Content-Type': 'application/json', ...ep.headers, ...sessionHeader() },
    timeout: '600s',                                      // 대기열이 길어도 끊기지 않도록 (사용자 10명 × 건당 수십 초)
    tags: { name: 'chat' },
  });

  // 동시 요청 제한(GATEWAY_MAX_CONCURRENT)으로 거절된 요청은 의도한 동작이라 실패로 세지 않음
  //   처리 건수에서도 빼고, 게이트웨이가 알려준 시간(Retry-After 5초)만큼 쉬었다가 다시 보냄
  if (TARGET === 'gateway' && res.status === 503) {
    llmRejected.add(1);
    sleep(5);
    return;
  }
  llmRequests.add(1);

  const ok = check(res, {
    'status 200': (r) => r.status === 200,
    'no stream error': (r) => !/"finish_reason":\s*"error"/.test(r.body || ''),
  });
  if (!ok) {
    llmErrors.add(1);
    sleep(1);                                             // 실패가 빠르게 돌아와도 요청 간격 유지
    return;
  }

  llmDuration.add(res.timings.duration);
  // Hermes는 답을 시작하기 전에 빈 첫 청크를 즉시 보내므로 첫 바이트 시간이 의미 없음 → Ollama 직접일 때만 기록
  if (TARGET === 'ollama') llmTtfb.add(res.timings.waiting);
  const usage = lastUsage(res.body || '');
  if (usage) {
    promptTokens.add(usage.prompt_tokens || 0);
    completionTokens.add(usage.completion_tokens || 0);
  }

  sleep(1);
}
