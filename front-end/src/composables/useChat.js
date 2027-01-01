import { onMounted, reactive, ref } from 'vue';
import { streamChat } from '../api/chat.js';
import { loadChat, saveChat, userId } from '../utils/storage.js';

const ERRORS = {
  429: '이전 답변이 아직 끝나지 않았습니다. 잠시 후 다시 보내 주세요.',
  503: '지금 사용자가 많습니다. 잠시 후 다시 보내 주세요.',
};

/** 대화 1개의 상태와 동작. 화면이 어떻게 생겼는지는 모름 */
export function useChat(apiKey, onUnauthorized) {
  const chat = reactive(loadChat());
  const answer = ref(null); // 받고 있는 답변 { id, text }
  const draft = ref(''); // 입력 중인 질문
  const error = ref('');

  // 마지막이 질문이면 답변을 받다가 새로고침한 것. 똑같이 다시 보내면 하던 답변이 이어짐
  onMounted(() => {
    if (chat.messages.at(-1)?.role === 'user') receive();
  });

  function send() {
    const question = draft.value.trim();
    if (!question || answer.value) return;
    chat.messages.push({ role: 'user', content: question });
    saveChat(chat);
    draft.value = '';
    receive();
  }

  async function receive() {
    answer.value = { id: null, text: '' };
    error.value = '';
    try {
      const request = { key: apiKey, user: userId(), sessionId: chat.sessionId, messages: chat.messages };
      await streamChat(request, (text, id) => {
        answer.value.id = id;
        answer.value.text += text;
      });
      chat.messages.push({ role: 'assistant', content: answer.value.text });
    } catch (e) {
      if (e.status === 401) return onUnauthorized();
      // 질문을 입력창으로 되돌려 그대로 다시 보낼 수 있게 함
      draft.value = chat.messages.pop().content;
      error.value = ERRORS[e.status] ?? '답변을 받지 못했습니다. 다시 보내 주세요.';
    } finally {
      answer.value = null;
    }
    saveChat(chat);
  }

  return { messages: chat.messages, answer, draft, error, send };
}
