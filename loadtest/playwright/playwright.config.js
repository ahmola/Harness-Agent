// @ts-check
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 10 * 60 * 1000,             // GPU 없이 돌리면 답변 하나에 수십 초 걸림
  expect: { timeout: 5 * 60 * 1000 },
  workers: 1,                          // 모델을 나눠 쓰지 않도록 하나씩 실행
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:8080',
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
});
