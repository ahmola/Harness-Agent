// 시나리오: 어떤 사용자가 몇 명, 언제 들어오는지
//   exec는 사용자 행동(users.js)의 함수 이름. userTypes는 결과를 나눠 볼 사용자 유형
import { DURATION, HOG_PARALLEL, NORMAL_START_DELAY, SCENARIO, USERS } from './config.js';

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

if (!SCENARIOS[SCENARIO]) throw new Error(`알 수 없는 SCENARIO: ${SCENARIO} (${Object.keys(SCENARIOS).join(' | ')})`);
export const scenario = SCENARIOS[SCENARIO];
