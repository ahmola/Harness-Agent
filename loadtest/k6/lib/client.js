// 채팅 요청 만들기
import http from 'k6/http';
import exec from 'k6/execution';
import { ENDPOINT, RUN_ID, TARGET } from './config.js';

export function chatBody(prompt) {
  return JSON.stringify({
    model: ENDPOINT.model,
    stream: true,
    stream_options: { include_usage: true },             // Ollama도 마지막 청크에 토큰 수를 보내도록
    // max_tokens를 보내지 않음: 실제 서비스처럼 모델이 원래 길이대로 답하게 함
    messages: [{ role: 'user', content: prompt }],
  });
}

// 새 대화의 세션 ID. 예: k6-1798469487123-3-12-n
//   Hermes는 같은 세션의 요청을 한 번에 하나씩 처리하므로, 일반 사용자는 요청마다 새 세션을 씀
export function newSession(kind) {
  return `k6-${RUN_ID}-${exec.vu.idInTest}-${exec.vu.iterationInInstance}-${kind}`;
}

// 요청 파라미터
//   X-Hermes-Session-Id: 게이트웨이는 그대로 Hermes로 전달. Ollama 직접일 때는 보내지 않음
//   X-User-Id: 지금은 아무도 쓰지 않음. 사용자별 제어를 할 계층이 쓸 자리
export function chatParams({ session, user, userType, timeout }) {
  const headers = { 'Content-Type': 'application/json', ...ENDPOINT.headers, 'X-User-Id': user };
  if (TARGET !== 'ollama') headers['X-Hermes-Session-Id'] = session;
  return { headers, timeout: `${timeout}s`, tags: { name: 'chat', user_type: userType } };
}

export const postChat = (body, params) => http.post(ENDPOINT.url, body, params);
export const postChatAsync = (body, params) => http.asyncRequest('POST', ENDPOINT.url, body, params);
export const postChatBatch = (requests) =>
  http.batch(requests.map(({ body, params }) => ['POST', ENDPOINT.url, body, params]));

// 대상에 연결·인증이 되는지 확인. 실패하면 이유를 담아 반환
export function preflight() {
  const url = ENDPOINT.url.replace('/chat/completions', '/models');
  const res = http.get(url, { headers: ENDPOINT.headers, tags: { name: 'preflight' } });
  if (res.status === 200) return null;
  if (res.status === 401 && TARGET === 'gateway') {
    return 'gateway 인증 실패(401). .env의 GATEWAY_API_KEY와 게이트웨이 컨테이너의 키가 다름 ' +
      '→ docker compose up -d --force-recreate gateway';
  }
  if (res.status === 401) {
    return `${TARGET} 인증 실패(401). Hermes는 데이터 폴더의 .env(/opt/data/.env)에 있는 API_SERVER_KEY를 ` +
      'compose 환경 변수보다 우선함 → 그 줄을 지우고 hermes 재시작 (README 트러블슈팅 참고)';
  }
  return `${TARGET} 연결 실패: ${url} → status ${res.status}`;
}
