// 채팅 화면 테스트: 실제 브라우저로 키를 입력하고 질문을 타이핑함
//   과부하, 중복 요청, 독점은 k6가 확인하므로 여기서는 화면이 있어야만 알 수 있는 두 가지만 봄
const { test, expect } = require('@playwright/test');

const API_KEY = process.env.GATEWAY_API_KEY;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('API 키').fill(API_KEY);
  await page.getByRole('button', { name: '시작하기' }).click();
  await expect(page.getByLabel('질문')).toBeVisible();
});

async function ask(page, question) {
  await page.getByLabel('질문').pressSequentially(question);
  await page.getByRole('button', { name: '보내기' }).click();
}

/** 답변이 화면에 length자 이상 보일 때까지 기다렸다가 그때의 답변을 돌려줌. 화면이 그려질 때마다 확인 */
async function answerShown(page, length) {
  const shown = await page.waitForFunction((min) => {
    const error = document.querySelector('[role=alert]');
    if (error) throw new Error(`화면에 오류가 표시됨: ${error.textContent}`);
    const answer = document.querySelector('[data-answer-id]');
    return answer?.textContent.length >= min && { id: answer.dataset.answerId, text: answer.textContent };
  }, length);
  return shown.jsonValue();
}

/** 답변이 끝날 때까지 기다렸다가 전체 답변을 돌려줌 */
async function finishedAnswer(page) {
  const answer = page.getByTestId('answer');
  await expect(answer).not.toHaveAttribute('aria-busy');
  await expect(page.getByRole('alert')).toHaveCount(0);
  return answer.textContent();
}

test('질문하면 답변이 생성되는 대로 화면에 나온다', async ({ page }) => {
  await ask(page, '컨테이너와 가상 머신의 차이를 세 문장으로 설명해줘');
  const sentAt = Date.now();
  await expect(page.getByRole('heading', { name: '컨테이너와 가상 머신' })).toBeVisible();

  const first = await answerShown(page, 1);
  const firstAt = Date.now();
  const final = await finishedAnswer(page);

  // 한꺼번에 나타나지 않고 이어서 늘어남
  expect(final.length).toBeGreaterThan(first.text.length);
  expect(final.startsWith(first.text)).toBe(true);

  const seconds = (at) => ((at - sentAt) / 1000).toFixed(1);
  console.log(`첫 글자가 보일 때까지 ${seconds(firstAt)}초 | 답변이 끝날 때까지 ${seconds(Date.now())}초`);
});

test('답변 도중 새로고침해도 하던 답변이 이어진다', async ({ page }) => {
  await ask(page, '비동기 처리가 필요한 상황을 예시와 함께 설명해줘');
  const before = await answerShown(page, 20);

  await page.reload();
  const after = await answerShown(page, before.text.length);
  expect(after.id).toBe(before.id); // 새로 생성했다면 답변 ID가 달라짐

  const final = await finishedAnswer(page);
  expect(final.startsWith(before.text)).toBe(true);
  expect(final.length).toBeGreaterThan(before.text.length);
});
