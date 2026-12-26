// 사용자 체감 지연 측정
// 프런트엔드가 남기는 Performance mark(front-end/README.md의 측정 규약)를 읽어서
//   - 전송 → 첫 글자 표시 (체감 TTFT)
//   - 전송 → 답변 완료
// 를 기록하고, Pushgateway를 거쳐 Prometheus로 보낸다.
const { test, expect } = require('@playwright/test');

const ITERATIONS = Number(process.env.ITERATIONS || 5);
const PUSHGATEWAY_URL = process.env.PUSHGATEWAY_URL || '';
const SCENARIO = process.env.SCENARIO || 'baseline';   // 예: baseline, k6-10vus

const PROMPTS = [
  '로컬 LLM을 서비스에 연동할 때 주의할 점을 3가지로 정리해줘.',
  'HTTP 캐시와 애플리케이션 캐시의 차이를 짧게 설명해줘.',
  '멀티스레드와 멀티프로세스를 언제 써야 하는지 예시와 함께 알려줘.',
];

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function pushMetrics(ttft, complete) {
  if (!PUSHGATEWAY_URL) return;
  const lines = [
    '# TYPE browser_ttft_seconds gauge',
    ...['50', '95'].map((p) => `browser_ttft_seconds{quantile="0.${p}"} ${percentile(ttft, p) / 1000}`),
    '# TYPE browser_complete_seconds gauge',
    ...['50', '95'].map((p) => `browser_complete_seconds{quantile="0.${p}"} ${percentile(complete, p) / 1000}`),
    '',
  ].join('\n');
  const res = await fetch(`${PUSHGATEWAY_URL}/metrics/job/playwright/scenario/${SCENARIO}`, {
    method: 'PUT',
    body: lines,
  });
  if (!res.ok) throw new Error(`Pushgateway 전송 실패: ${res.status}`);
}

test('채팅 화면 체감 지연', async ({ page }) => {
  await page.goto('/');
  const input = page.getByTestId('chat-input');
  const send = page.getByTestId('chat-send');
  const ttft = [];
  const complete = [];

  for (let i = 0; i < ITERATIONS; i++) {
    await input.fill(PROMPTS[i % PROMPTS.length]);
    await send.click();

    // 프런트엔드가 chat:done mark를 남길 때까지 대기 (i+1번째 완료)
    await page.waitForFunction(
      (n) => performance.getEntriesByName('chat:done').length >= n,
      i + 1,
      { timeout: 5 * 60 * 1000 },
    );

    const m = await page.evaluate((idx) => {
      const at = (name) => performance.getEntriesByName(name)[idx].startTime;
      return {
        ttft: at('chat:first-token') - at('chat:send'),
        complete: at('chat:done') - at('chat:send'),
        failed: performance.getEntriesByName('chat:error').length > 0,
      };
    }, i);

    expect(m.failed, '응답 중 오류 발생').toBe(false);
    ttft.push(m.ttft);
    complete.push(m.complete);
  }

  console.log(
    `[${SCENARIO}] 체감 TTFT p50=${percentile(ttft, 50).toFixed(0)}ms p95=${percentile(ttft, 95).toFixed(0)}ms | ` +
    `완료 p50=${percentile(complete, 50).toFixed(0)}ms p95=${percentile(complete, 95).toFixed(0)}ms`,
  );
  await pushMetrics(ttft, complete);
});
