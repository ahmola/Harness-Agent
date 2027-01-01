// 브라우저에 남기는 값
//   localStorage  : 탭을 닫아도 남고 모든 탭이 공유 → API 키, 사용자 ID
//   sessionStorage: 탭마다 따로, 새로고침해도 남음    → 대화

const randomId = () =>
  // crypto.randomUUID()는 https나 localhost에서만 쓸 수 있어 직접 만듦
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export const apiKey = {
  load: () => localStorage.getItem('api-key'),
  save: (key) => localStorage.setItem('api-key', key),
  clear: () => localStorage.removeItem('api-key'),
};

/** 백엔드가 사용자별 생성 수를 셀 때 쓰는 값. 같은 브라우저의 탭은 모두 한 사용자 */
export function userId() {
  const id = localStorage.getItem('user-id') ?? randomId();
  localStorage.setItem('user-id', id);
  return id;
}

/** messages: [{ role, content }]. 마지막이 user면 아직 답을 받지 못한 질문 */
export function loadChat() {
  return JSON.parse(sessionStorage.getItem('chat')) ?? { sessionId: `web-${randomId()}`, messages: [] };
}

export const saveChat = (chat) => sessionStorage.setItem('chat', JSON.stringify(chat));
