// 실행 설정: 환경 변수(.env → tests/compose.yaml)를 한곳에서 읽음

const env = (name, fallback) => (__ENV[name] === undefined || __ENV[name] === '' ? fallback : __ENV[name]);

export const TARGET = env('TARGET', 'gateway');            // gateway | hermes | ollama
export const SCENARIO = env('SCENARIO', 'basic');          // basic | control | resubmit | hog

export const TIMEOUT_FACTOR = Number(env('LOADTEST_TIMEOUT_FACTOR', 3));      // 타임아웃 = 기준 응답 시간 × 이 값
export const BASELINE_SECONDS = Number(env('LOADTEST_BASELINE_SECONDS', 0));  // 0이면 시작 전에 측정

export const USERS = Number(env('LOADTEST_USERS', 2));                 // control·resubmit·hog의 일반 사용자 수
export const DURATION = env('LOADTEST_DURATION', '5m');                // control·resubmit·hog의 실행 시간
export const HOG_PARALLEL = Number(env('LOADTEST_HOG_PARALLEL', 4));   // hog 사용자 1명이 연 탭 수 (= 동시에 보내는 요청 수)
export const RESUBMIT_DELAY = Number(env('LOADTEST_RESUBMIT_DELAY', 3)); // 첫 요청 후 다시 보낼 때까지(초)
export const NORMAL_START_DELAY = RESUBMIT_DELAY + 2;       // resubmit·hog에서 일반 사용자가 늦게 들어오는 시간(초). 다시 보낸 요청까지 자리를 잡은 뒤

export const RUN_ID = Date.now();                          // 실행마다 달라서 이전 테스트의 세션과 겹치지 않음

// 요청을 보낼 곳
//   gateway: k6 → Gateway → Backend → Hermes → Ollama (실제 서비스 경로. CHAT_UPSTREAM=hermes면 Backend를 거치지 않음)
//   hermes : k6 → Hermes → Ollama
//   ollama : k6 → Ollama (기준선, 하네스 오버헤드 비교용)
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
    model: env('MODEL', 'harness-chat'),                   // Hermes와 같은 모델·설정 (harness/serving/Modelfile)
    headers: {},
  },
};

if (!ENDPOINTS[TARGET]) throw new Error(`알 수 없는 TARGET: ${TARGET} (gateway | hermes | ollama)`);
export const ENDPOINT = ENDPOINTS[TARGET];
