// LLM 채팅 부하 테스트
//
// 일반 백엔드와 다른 LLM 하네스의 과부하 상황을 재현함
//   (요청 하나가 수십 초, 모델 하나를 모두가 나눠 씀, 세션이 있음)
//
//   SCENARIO=basic    : 사용자를 1명 → 5명 → 10명으로 늘림. 대기열이 생기는 지점과 처리량 한계
//   SCENARIO=control  : 일반 사용자만. resubmit·hog와 비교할 기준 (대조군)
//   SCENARIO=resubmit : 일반 사용자 + 답변을 기다리던 중 같은 세션으로 다시 보내는 사용자 (중복 클릭, 다른 탭)
//   SCENARIO=hog      : 일반 사용자 + 탭 여러 개를 열어 서로 다른 대화를 동시에 보내는 사용자 1명 (여러 탭, 스크립트)
//   resubmit·hog는 문제 사용자가 먼저 자리를 차지한 상태에서 일반 사용자가 들어옴 (먼저 온 쪽이 유리한 최악의 경우를 매번 똑같이 재현)
//
// 타임아웃은 하드웨어가 바뀌어도 같은 의미가 되도록 상대값
//   타임아웃 = 기준 응답 시간(대기열 없을 때 요청 1건) × LOADTEST_TIMEOUT_FACTOR
//   타임아웃 안에 끝난 성공 요청 = 굿풋
//
// k6는 응답을 끝까지 받은 뒤 처리하므로 청크별 도착 시간(TTFT)은 알 수 없음 → smoke, Playwright로 측정
//
// 구성: lib/config.js(설정) · lib/client.js(요청) · lib/prompts.js(질문) · lib/metrics.js(지표·결과 분류)
import exec from 'k6/execution';
import { sleep } from 'k6';
import { setTimeout } from 'k6/timers';
import {
  SCENARIO, TARGET, TIMEOUT_FACTOR, BASELINE_SECONDS, USERS, DURATION, HOG_PARALLEL, RESUBMIT_DELAY, NORMAL_START_DELAY, RUN_ID,
} from './lib/config.js';
import { chatBody, chatParams, newSession, postChat, postChatAsync, preflight } from './lib/client.js';
import { BASELINE_PROMPTS, nextPrompt } from './lib/prompts.js';
import { Outcome, isStreamError, record, perUserTypeSummary } from './lib/metrics.js';

// ── 시나리오 ────────────────────────────────────────────────

// 사용자 수를 줄이거나 테스트를 끝낼 때, 대기열에 있던 요청이 끝날 때까지 기다림
// (기본 30초면 대기 중이던 요청이 "interrupted"로 버려지고 성공률에서도 빠져 결과가 좋아 보임)
const WAIT_FOR_QUEUE = { gracefulStop: '10m' };

const steady = (fn, vus) => ({ executor: 'constant-vus', vus, duration: DURATION, exec: fn, ...WAIT_FOR_QUEUE });

// 문제 사용자가 먼저 시작하고, 일반 사용자는 조금 뒤에 들어옴
//   같이 시작하면 누가 먼저 자리를 잡는지가 실행마다 달라져, 피해가 드러나는지도 운에 맡겨짐
const normalAfter = (problemUser) => ({
  ...problemUser,
  normal: { ...steady('normalUser', USERS), startTime: `${NORMAL_START_DELAY}s` },
});

const SCENARIOS = {
  basic: {
    userTypes: ['normal'],
    executors: {
      basic: {
        executor: 'ramping-vus',
        startVUs: 1,                                     // 0에서 시작하면 첫 단계 1분 동안 사용자가 0명으로 비어 있음
        stages: [
          { duration: '1m', target: 1 },
          { duration: '2m', target: 5 },
          { duration: '2m', target: 10 },
          { duration: '1m', target: 0 },
        ],
        gracefulRampDown: '10m',
        exec: 'normalUser',
        ...WAIT_FOR_QUEUE,
      },
    },
  },
  control: {
    userTypes: ['normal'],
    executors: { normal: steady('normalUser', USERS) },
  },
  resubmit: {
    userTypes: ['normal', 'resubmit', 'resubmit_dup'],
    executors: normalAfter({ resubmit: steady('resubmitUser', 1) }),
  },
  hog: {
    userTypes: ['normal', 'hog'],
    executors: normalAfter({ hog: steady('hogTab', HOG_PARALLEL) }),
  },
};

const scenario = SCENARIOS[SCENARIO];
if (!scenario) throw new Error(`알 수 없는 SCENARIO: ${SCENARIO} (${Object.keys(SCENARIOS).join(' | ')})`);

export const options = {
  scenarios: scenario.executors,
  // 시작 전 기준 응답 시간 측정은 모델 로딩까지 포함해 수 분 걸릴 수 있음 (k6 기본은 60초)
  setupTimeout: '15m',
  thresholds: {
    // 응답을 받은 요청 중 본문 검사까지 통과한 비율. 타임아웃·거절은 부하 실험에서 의도한 결과라 여기서 빠짐
    checks: ['rate>0.95'],
    ...perUserTypeSummary(scenario.userTypes),
  },
  tags: { target: TARGET, test_scenario: SCENARIO },
};

// ── 시작 전 ─────────────────────────────────────────────────

// 1) 대상에 연결·인증이 되는지 확인. 실패하면 부하를 걸지 않고 바로 중단
//    (인증 실패 상태로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내고, 결과도 의미가 없음)
// 2) 기준 응답 시간을 정하고 타임아웃을 계산
export function setup() {
  const problem = preflight();
  if (problem) exec.test.abort(problem);

  const baseline = BASELINE_SECONDS > 0 ? useFixedBaseline() : measureBaseline();
  const timeout = Math.round(baseline * TIMEOUT_FACTOR);
  console.log(`타임아웃: ${timeout}초 (= ${baseline}초 × ${TIMEOUT_FACTOR}) | 시나리오: ${SCENARIO}`);
  return { timeout };
}

// 사용자 1명이 대기열 없이 요청 1건을 보내고 걸린 시간(초)
function timeOneRequest(prompt, i) {
  const res = postChat(chatBody(prompt), {
    ...chatParams({ session: `k6-${RUN_ID}-baseline-${i}`, user: 'baseline', userType: 'baseline', timeout: 600 }),
    tags: { name: 'baseline' },
  });
  if (res.status !== 200 || isStreamError(res.body)) {
    exec.test.abort(`기준 응답 시간 측정 실패: status ${res.status} ${String(res.body).slice(0, 200)}`);
  }
  return res.timings.duration / 1000;
}

// 요청 3건을 차례로 보낸 중간값. 첫 요청이 모델을 메모리에 올리는 역할도 함
function measureBaseline() {
  const times = BASELINE_PROMPTS.map(timeOneRequest);
  const median = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
  const baseline = Math.round(median * 10) / 10;
  console.log(`기준 응답 시간: ${baseline}초 (측정값 ${times.map((t) => t.toFixed(1)).join(', ')}초의 중간값)`);
  return baseline;
}

// .env에 고정한 값을 씀. 모델만 미리 띄워 본 테스트 첫 요청에 로딩 시간이 섞이지 않게 함
function useFixedBaseline() {
  timeOneRequest(BASELINE_PROMPTS[0], 0);
  console.log(`기준 응답 시간: ${BASELINE_SECONDS}초 (LOADTEST_BASELINE_SECONDS로 고정)`);
  return BASELINE_SECONDS;
}

// ── 사용자 ──────────────────────────────────────────────────

// 다음 질문까지 쉬는 시간(초). 범위 안에서 흩뜨려 여러 사용자가 같은 순간에 몰리지 않게 함
//   답을 받은 사용자가 거절된 사용자보다 먼저 다시 보내면, 한번 잡은 자리를 계속 지켜 누가 먼저 잡았는지가 결과를 정함
//   그래서 답을 읽는 시간(READ)을 재시도 간격(RETRY)보다 길게 둠
const READ = [5, 10];
const RETRY = [4, 6];        // 게이트웨이가 알려준 Retry-After 5초 안팎
const sleepBetween = ([min, max]) => sleep(min + Math.random() * (max - min));
const pause = (outcomes) => sleepBetween(outcomes.every((o) => o === Outcome.REJECTED) ? RETRY : READ);
const userId = (prefix = 'user') => `${prefix}-${exec.vu.idInTest}`;

// 일반 사용자: 새 대화에서 질문 1개를 보내고 답을 기다림
export function normalUser({ timeout }) {
  const params = chatParams({ session: newSession('n'), user: userId(), userType: 'normal', timeout });
  pause([record(postChat(chatBody(nextPrompt()), params), 'normal')]);
}

// 다시 보내는 사용자: 답변을 기다리던 중 같은 세션으로 같은 질문을 한 번 더 보냄
//   Hermes는 같은 세션의 요청을 차례로 처리하므로, 두 번째 요청은 첫 번째가 끝난 뒤 답을 한 번 더 생성함
//   첫 요청이 그 전에 거절됐으면 기다리는 답변이 없으므로 다시 보내지 않음 (중복이 아니라 단순 재시도가 됨)
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export async function resubmitUser({ timeout }) {
  const body = chatBody(nextPrompt());
  const base = { session: newSession('r'), user: userId(), timeout };
  let finished = false;
  const first = postChatAsync(body, chatParams({ ...base, userType: 'resubmit' }))
    .then((res) => { finished = true; return record(res, 'resubmit'); });
  await wait(RESUBMIT_DELAY);
  const outcomes = [first];
  if (!finished) {
    outcomes.push(postChatAsync(body, chatParams({ ...base, userType: 'resubmit_dup' }))
      .then((res) => record(res, 'resubmit_dup')));
  }
  pause(await Promise.all(outcomes));
}

// 몰아 보내는 사용자의 탭 하나: 탭마다 다른 대화를 이어 감. 탭은 여러 개지만 사용자 ID는 모두 같음
export function hogTab({ timeout }) {
  const params = chatParams({ session: newSession('h'), user: 'hog', userType: 'hog', timeout });
  pause([record(postChat(chatBody(nextPrompt()), params), 'hog')]);
}
