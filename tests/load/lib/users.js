// 사용자 유형별 행동. 가상 사용자 1명이 테스트가 끝날 때까지 반복해서 실행함
import exec from 'k6/execution';
import { sleep } from 'k6';
import { setTimeout } from 'k6/timers';
import { RESUBMIT_DELAY } from './config.js';
import { chatBody, chatParams, newSession, postChat, postChatAsync } from './client.js';
import { Outcome, record } from './metrics.js';
import { nextPrompt } from './prompts.js';

// 다음 질문까지 쉬는 시간(초). 범위 안에서 흩뜨려 여러 사용자가 같은 순간에 몰리지 않게 함
//   답을 받은 사용자가 거절된 사용자보다 먼저 다시 보내면, 한번 잡은 자리를 계속 지켜 누가 먼저 잡았는지가 결과를 정함
//   그래서 답을 읽는 시간(READ)을 재시도 간격(RETRY)보다 길게 둠
const READ = [5, 10];
const RETRY = [4, 6];        // 게이트웨이가 알려준 Retry-After 5초 안팎
const sleepBetween = ([min, max]) => sleep(min + Math.random() * (max - min));
const pause = (outcomes) => sleepBetween(outcomes.every((o) => o === Outcome.REJECTED) ? RETRY : READ);
const userId = (prefix = 'user') => `${prefix}-${exec.vu.idInTest}`;

// 일반 사용자: 새 대화에서 질문 1개를 보내고 답을 기다림
export function normalUser({ timeout }) {
  const params = chatParams({ session: newSession('n'), user: userId(), userType: 'normal', timeout });
  pause([record(postChat(chatBody(nextPrompt()), params), 'normal')]);
}

// 다시 보내는 사용자: 답변을 기다리던 중 같은 세션으로 같은 질문을 한 번 더 보냄
//   Hermes는 같은 세션의 요청을 차례로 처리하므로, 두 번째 요청은 첫 번째가 끝난 뒤 답을 한 번 더 생성함
//   첫 요청이 그 전에 거절됐으면 기다리는 답변이 없으므로 다시 보내지 않음 (중복이 아니라 단순 재시도가 됨)
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export async function resubmitUser({ timeout }) {
  const body = chatBody(nextPrompt());
  const base = { session: newSession('r'), user: userId(), timeout };
  let finished = false;
  const first = postChatAsync(body, chatParams({ ...base, userType: 'resubmit' }))
    .then((res) => { finished = true; return record(res, 'resubmit'); });
  await wait(RESUBMIT_DELAY);
  const outcomes = [first];
  if (!finished) {
    outcomes.push(postChatAsync(body, chatParams({ ...base, userType: 'resubmit_dup' }))
      .then((res) => record(res, 'resubmit_dup')));
  }
  pause(await Promise.all(outcomes));
}

// 몰아 보내는 사용자의 탭 하나: 탭마다 다른 대화를 이어 감. 탭은 여러 개지만 사용자 ID는 모두 같음
export function hogTab({ timeout }) {
  const params = chatParams({ session: newSession('h'), user: 'hog', userType: 'hog', timeout });
  pause([record(postChat(chatBody(nextPrompt()), params), 'hog')]);
}
