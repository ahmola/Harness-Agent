// 기준 응답 시간: 대기열이 없을 때 요청 1건이 걸리는 시간(초). 타임아웃을 정하는 데 씀
import exec from 'k6/execution';
import { BASELINE_SECONDS, RUN_ID } from './config.js';
import { chatBody, chatParams, postChat } from './client.js';
import { isStreamError } from './metrics.js';
import { BASELINE_PROMPTS } from './prompts.js';

export const baselineSeconds = () => (BASELINE_SECONDS > 0 ? useFixed() : measure());

// 사용자 1명이 대기열 없이 요청 1건을 보내고 걸린 시간(초)
function timeOneRequest(prompt, i) {
  const res = postChat(chatBody(prompt), {
    ...chatParams({ session: `k6-${RUN_ID}-baseline-${i}`, user: 'baseline', userType: 'baseline', timeout: 600 }),
    tags: { name: 'baseline' },
  });
  if (res.status !== 200 || isStreamError(res.body)) {
    exec.test.abort(`기준 응답 시간 측정 실패: status ${res.status} ${String(res.body).slice(0, 200)}`);
  }
  return res.timings.duration / 1000;
}

// 요청 3건을 차례로 보낸 중간값. 첫 요청이 모델을 메모리에 올리는 역할도 함
function measure() {
  const times = BASELINE_PROMPTS.map(timeOneRequest);
  const median = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
  const baseline = Math.round(median * 10) / 10;
  console.log(`기준 응답 시간: ${baseline}초 (측정값 ${times.map((t) => t.toFixed(1)).join(', ')}초의 중간값)`);
  return baseline;
}

// .env에 고정한 값을 씀. 모델만 미리 띄워 본 테스트 첫 요청에 로딩 시간이 섞이지 않게 함
function useFixed() {
  timeOneRequest(BASELINE_PROMPTS[0], 0);
  console.log(`기준 응답 시간: ${BASELINE_SECONDS}초 (LOADTEST_BASELINE_SECONDS로 고정)`);
  return BASELINE_SECONDS;
}
