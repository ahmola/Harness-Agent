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
// 구성: lib/scenarios.js(누가 언제) · lib/users.js(무엇을 하는지) · lib/baseline.js(기준 응답 시간)
//       lib/client.js(요청) · lib/prompts.js(질문) · lib/metrics.js(지표·결과 분류) · lib/config.js(설정)
import exec from 'k6/execution';
import { baselineSeconds } from './lib/baseline.js';
import { preflight } from './lib/client.js';
import { SCENARIO, TARGET, TIMEOUT_FACTOR } from './lib/config.js';
import { perUserTypeSummary } from './lib/metrics.js';
import { scenario } from './lib/scenarios.js';

// k6는 시나리오의 exec에 적은 함수를 이 파일에서 찾음
export { normalUser, resubmitUser, hogTab } from './lib/users.js';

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

// 본 테스트 전에 한 번 실행
// 1) 대상에 연결·인증이 되는지 확인. 실패하면 부하를 걸지 않고 바로 중단
//    (인증 실패 상태로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내고, 결과도 의미가 없음)
// 2) 기준 응답 시간을 정하고 타임아웃을 계산해 모든 사용자에게 전달
export function setup() {
  const problem = preflight();
  if (problem) exec.test.abort(problem);

  const baseline = baselineSeconds();
  const timeout = Math.round(baseline * TIMEOUT_FACTOR);
  console.log(`타임아웃: ${timeout}초 (= ${baseline}초 × ${TIMEOUT_FACTOR}) | 시나리오: ${SCENARIO}`);
  return { timeout };
}
