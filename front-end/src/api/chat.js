// 게이트웨이의 OpenAI 호환 API 호출

/** status: HTTP 상태 코드. 연결이 안 됐거나 답변이 중간에 끊겼으면 없음 */
export class ApiError extends Error {
  constructor(status) {
    super(`api error: ${status ?? 'stream'}`);
    this.status = status;
  }
}

export async function checkKey(key) {
  const res = await fetch('/v1/models', { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new ApiError(res.status);
}

/**
 * 질문을 보내고, 답변 조각이 도착할 때마다 onText(조각, 답변 ID)를 부름
 *
 * 같은 사용자·대화·본문으로 다시 보내면 백엔드가 진행 중인 답변을 처음부터 보여주므로,
 * 본문은 messages만으로 정해져야 함 (시각이나 난수를 넣으면 이어지지 않음)
 */
export async function streamChat({ key, user, sessionId, messages }, onText) {
  const res = await fetch('/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'X-User-Id': user,
      'X-Hermes-Session-Id': sessionId,
    },
    body: JSON.stringify({ model: 'harness-chat', stream: true, messages }),
  });
  if (!res.ok) throw new ApiError(res.status);

  let finishReason = null;
  for await (const data of readEvents(res.body)) {
    if (data === '[DONE]') break;
    const chunk = JSON.parse(data);
    const choice = chunk.choices?.[0];
    if (choice?.delta?.content) onText(choice.delta.content, chunk.id);
    finishReason = choice?.finish_reason ?? finishReason;
  }
  // Hermes는 실패해도 200으로 시작하고 finish_reason으로만 알림. 없으면 중간에 끊긴 것
  if (finishReason === null || finishReason === 'error') throw new ApiError();
}

/** SSE 본문에서 "data: ..." 줄을 하나씩 꺼냄. 조각이 줄 중간에서 잘려 와도 이어 붙임 */
async function* readEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    const lines = (rest + value).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
}
