// 지표와 결과 분류
//   채팅 요청 1건은 성공 / 실패 / 타임아웃 / 거절 중 하나로 끝남 (시작 전 인증 확인·기준 측정 요청은 집계하지 않음)
//   모든 지표에 user_type 태그를 붙여 사용자 유형별로 나눠 봄
import { check } from 'k6';
import { Trend, Counter } from 'k6/metrics';
import { TARGET } from './config.js';

const metrics = {
  requests: new Counter('llm_requests'),                 // 응답을 끝까지 받은 요청 (성공 + 실패). 초당 값 = 처리량
  success: new Counter('llm_success'),                   // 성공 = 굿풋. 타임아웃 안에 정상 응답
  errors: new Counter('llm_errors'),                     // 실패 (HTTP 오류 + 스트림 안의 실패)
  timeouts: new Counter('llm_timeouts'),                 // 타임아웃: 사용자가 기다리다 포기 (k6가 연결을 끊음)
  rejected: new Counter('llm_rejected'),                 // 처리하지 않고 바로 거절한 요청 (REJECT_STATUS)
  duration: new Trend('llm_duration', true),             // 요청 → 응답 완료 (대기열 대기 포함). 성공만
  ttfb: new Trend('llm_ttfb', true),                     // 첫 바이트. Ollama 직접일 때만 (≈ 대기 + TTFT)
  promptTokens: new Counter('llm_prompt_tokens'),        // 입력 토큰 (응답의 usage)
  completionTokens: new Counter('llm_completion_tokens'), // 출력 토큰 (응답의 usage). 초당 값 = 시스템 처리량
};

export const Outcome = { SUCCESS: 'success', ERROR: 'error', TIMEOUT: 'timeout', REJECTED: 'rejected' };

const K6_REQUEST_TIMEOUT = 1050;                         // k6 오류 코드: 요청 타임아웃

// 과부하 방지로 거절했다는 응답. 고장이 아니므로 실패와 따로 셈
//   503: 전체 제한 (게이트웨이 또는 백엔드) · 429: 사용자별 제한 · 409: 같은 세션의 요청이 처리 중
const REJECT_STATUS = [503, 429, 409];

// Hermes는 스트리밍 중 실패해도 HTTP 200을 반환하고, 실패는 본문의 finish_reason: "error"로만 알림
//   → 상태 코드뿐 아니라 본문까지 검사해야 실패율이 정확함
export const isStreamError = (body) => /"finish_reason":\s*"error"/.test(body || '');

// 응답 1건을 분류하고 지표에 기록
export function record(res, userType) {
  const tags = { user_type: userType };

  if (res.error_code === K6_REQUEST_TIMEOUT) {
    metrics.timeouts.add(1, tags);
    return Outcome.TIMEOUT;
  }
  if (REJECT_STATUS.includes(res.status)) {
    metrics.rejected.add(1, tags);
    return Outcome.REJECTED;
  }

  metrics.requests.add(1, tags);
  const ok = check(res, {
    'status 200': (r) => r.status === 200,
    'no stream error': (r) => !isStreamError(r.body),
  }, tags);
  if (!ok) {
    metrics.errors.add(1, tags);
    return Outcome.ERROR;
  }

  metrics.success.add(1, tags);
  metrics.duration.add(res.timings.duration, tags);
  // Hermes는 답을 시작하기 전에 빈 첫 청크를 즉시 보내므로 첫 바이트 시간이 의미 없음 → Ollama 직접일 때만
  if (TARGET === 'ollama') metrics.ttfb.add(res.timings.waiting, tags);
  const usage = lastUsage(res.body);
  if (usage) {
    metrics.promptTokens.add(usage.prompt_tokens || 0, tags);
    metrics.completionTokens.add(usage.completion_tokens || 0, tags);
  }
  return Outcome.SUCCESS;
}

// 스트림 마지막 청크의 usage에서 토큰 수 추출
function lastUsage(body) {
  const matches = (body || '').match(/"usage":\s*\{[^}]*\}/g);
  if (!matches) return null;
  try {
    return JSON.parse(`{${matches[matches.length - 1]}}`).usage;
  } catch (e) {
    return null;
  }
}

// 사용자 유형별 결과를 요약에 따로 표시
//   k6는 기준(threshold)을 건 태그별 지표만 요약에 나눠 보여줌. 항상 통과하는 조건이라 판정에는 영향 없음
export function perUserTypeSummary(userTypes) {
  const out = {};
  for (const t of userTypes) {
    out[`llm_success{user_type:${t}}`] = ['count>=0'];
    out[`llm_timeouts{user_type:${t}}`] = ['count>=0'];
    out[`llm_rejected{user_type:${t}}`] = ['count>=0'];
    out[`llm_duration{user_type:${t}}`] = ['max>=0'];
  }
  return out;
}
