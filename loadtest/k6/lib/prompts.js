// 질문 목록: prompts.json (모두 30자, 같은 형식)
import exec from 'k6/execution';
import { HOG_PARALLEL } from './config.js';

const FILE = JSON.parse(open('../prompts.json'));

// 기준 응답 시간 측정용 질문. 본 테스트 질문과 겹치지 않음
export const BASELINE_PROMPTS = FILE.baseline;

// 고유 질문 사이사이에 반복 질문을 3번씩 연달아 끼워 넣음 → 프롬프트 캐시 확인용
//   예: u0 u1 u2 R1 R1 R1 u3 ... u17 R2 R2 R2 u18 ... u32 R3 R3 R3 u33 ...
//   첫 반복은 사용자 1명 구간에 들어가도록 앞쪽에 둠
const PROMPTS = (() => {
  const insertAfter = [2, 17, 32];
  const seq = [];
  FILE.unique.forEach((q, i) => {
    seq.push(q);
    const k = insertAfter.indexOf(i);
    if (k >= 0) seq.push(FILE.repeat[k], FILE.repeat[k], FILE.repeat[k]);
  });
  return seq;
})();

// 시나리오 전체 순번으로 고름 → 사용자마다 다른 질문을 받음
//   (사용자별 반복 횟수(__ITER)로 고르면 모든 사용자가 같은 순서로 같은 질문을 보내 서로 겹침)
//   resubmit·hog 사용자는 목록 중간부터 골라 일반 사용자와 겹치지 않게 함. hog는 한 번에 여러 개를 씀
export function nextPrompt(k = 0) {
  const name = exec.scenario.name;
  const offset = name === 'resubmit' || name === 'hog' ? Math.floor(PROMPTS.length / 2) : 0;
  const stride = name === 'hog' ? HOG_PARALLEL : 1;
  return PROMPTS[(offset + exec.scenario.iterationInTest * stride + k) % PROMPTS.length];
}
