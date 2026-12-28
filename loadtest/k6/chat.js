// LLM 채팅 부하 테스트
// - Hermes는 스트리밍 중 실패해도 HTTP 200을 반환하고, 실패는 본문의 finish_reason: "error"로만 알림
//   → 상태 코드뿐 아니라 본문까지 검사해야 실패율이 정확함
// - k6는 응답을 끝까지 받은 뒤 처리하므로 청크별 도착 시간을 알 수 없음
//   → 첫 바이트 시간(TTFB)만 기록. 정확한 TTFT는 api-server에서 측정 (구현 예정)
// - TARGET=hermes : k6 → Hermes → Ollama   (Harness 포함)
//   TARGET=ollama : k6 → Ollama             (기준선, Hermes 오버헤드 비교용)
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const TARGET = __ENV.TARGET || 'hermes';
const MODEL = __ENV.MODEL || 'qwen3:4b-instruct-2507-q4_K_M';

const ENDPOINTS = {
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

const ttfb = new Trend('llm_ttfb', true);              // 첫 바이트까지 시간 (ms)
const tokensPerSec = new Trend('llm_tokens_per_sec');  // 생성 속도 (스트림 청크 기준 근사)
const llmErrors = new Counter('llm_errors');

// 동시 사용자를 단계적으로 늘려 병목 지점을 찾음
export const options = {
  stages: [
    { duration: '1m', target: 1 },
    { duration: '2m', target: 5 },
    { duration: '2m', target: 10 },
    { duration: '1m', target: 0 },
  ],
  thresholds: {
    checks: ['rate>0.95'],                              // 본문 검사까지 포함한 성공률 95% 이상
  },
  tags: { target: TARGET },
};

const PROMPTS = [
  '로컬 LLM을 서비스에 연동할 때 주의할 점을 3가지로 정리해줘.',
  'HTTP 캐시와 애플리케이션 캐시의 차이를 짧게 설명해줘.',
  '멀티스레드와 멀티프로세스를 언제 써야 하는지 예시와 함께 알려줘.',
];

// 시작 전 한 번: 대상에 연결·인증이 되는지 확인. 실패하면 부하를 걸지 않고 바로 중단
// (인증 실패 상태로 돌리면 401이 수 ms 만에 돌아와 초당 수백 건을 보내고, 결과도 의미가 없음)
export function setup() {
  const ep = ENDPOINTS[TARGET];
  const modelsUrl = ep.url.replace('/chat/completions', '/models');
  const res = http.get(modelsUrl, { headers: ep.headers, tags: { name: 'preflight' } });
  if (res.status === 401) {
    exec.test.abort(
      `${TARGET} 인증 실패(401). Hermes는 데이터 폴더의 .env(/opt/data/.env)에 있는 API_SERVER_KEY를 ` +
      `compose 환경 변수보다 우선함 → 그 줄을 지우고 hermes 재시작 (README 트러블슈팅 참고)`);
  }
  if (res.status !== 200) {
    exec.test.abort(`${TARGET} 연결 실패: ${modelsUrl} → status ${res.status}`);
  }
}

export default function () {
  const ep = ENDPOINTS[TARGET];
  const body = JSON.stringify({
    model: ep.model,
    stream: true,
    max_tokens: 256,                                    // 응답 길이를 고정해 실험 간 비교 가능하게
    messages: [{ role: 'user', content: PROMPTS[__ITER % PROMPTS.length] }],
  });

  const res = http.post(ep.url, body, {
    headers: { 'Content-Type': 'application/json', ...ep.headers },
    timeout: '300s',
  });

  const ok = check(res, {
    'status 200': (r) => r.status === 200,
    'no stream error': (r) => !/"finish_reason":\s*"error"/.test(r.body || ''),
  });
  if (!ok) {
    llmErrors.add(1);
    sleep(1);                                           // 실패가 빠르게 돌아와도 요청 간격 유지
    return;
  }

  ttfb.add(res.timings.waiting);
  const chunks = (res.body.match(/^data: .*"content":/gm) || []).length;  // 내용이 담긴 청크만
  const genSeconds = (res.timings.duration - res.timings.waiting) / 1000;
  if (genSeconds > 0) tokensPerSec.add(chunks / genSeconds);

  sleep(1);
}
