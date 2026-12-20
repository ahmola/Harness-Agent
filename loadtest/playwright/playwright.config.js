// @ts-check
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 15 * 60 * 1000,          // 부하 중에는 응답이 느리므로 넉넉하게
  workers: 1,                       // 브라우저는 소수만: 부하는 k6가 만들고, 여기서는 체감 속도만 측정
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL || 'http://web',
    trace: 'off',
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
});
