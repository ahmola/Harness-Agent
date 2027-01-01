import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  // 개발 서버(npm run dev)에서만 사용: API 요청은 게이트웨이로 넘김
  server: { proxy: { '/v1': 'http://localhost:8080' } },
});
