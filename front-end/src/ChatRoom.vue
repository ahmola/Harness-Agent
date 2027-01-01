<script setup>
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { streamChat } from './api.js';
import { loadChat, saveChat, userId } from './storage.js';

const ERRORS = {
  429: '이전 답변이 아직 끝나지 않았습니다. 잠시 후 다시 보내 주세요.',
  503: '지금 사용자가 많습니다. 잠시 후 다시 보내 주세요.',
};

const props = defineProps({ apiKey: { type: String, required: true } });
const emit = defineEmits(['unauthorized']);

const chat = reactive(loadChat());
const answer = ref(null); // 받고 있는 답변 { id, text }
const draft = ref('');
const error = ref('');
const input = ref(null);

const canSend = computed(() => draft.value.trim() && !answer.value);

onMounted(() => {
  // 마지막이 질문이면 답변을 받다가 새로고침한 것. 똑같이 다시 보내면 하던 답변이 이어짐
  if (chat.messages.at(-1)?.role === 'user') receive();
  scrollToEnd();
  input.value.focus();
});

function send() {
  if (!canSend.value) return;
  chat.messages.push({ role: 'user', content: draft.value.trim() });
  saveChat(chat);
  draft.value = '';
  receive();
}

async function receive() {
  answer.value = { id: null, text: '' };
  error.value = '';
  scrollToEnd();
  try {
    const request = { key: props.apiKey, user: userId(), sessionId: chat.sessionId, messages: chat.messages };
    await streamChat(request, (text, id) => {
      const follow = isAtEnd();
      answer.value.id = id;
      answer.value.text += text;
      if (follow) scrollToEnd();
    });
    chat.messages.push({ role: 'assistant', content: answer.value.text });
  } catch (e) {
    if (e.status === 401) return emit('unauthorized');
    // 질문을 입력창으로 되돌려 그대로 다시 보낼 수 있게 함
    draft.value = chat.messages.pop().content;
    error.value = ERRORS[e.status] ?? '답변을 받지 못했습니다. 다시 보내 주세요.';
  } finally {
    answer.value = null;
  }
  saveChat(chat);
}

function onEnter(event) {
  // 한글을 조합하는 중의 Enter는 글자를 확정하는 것이므로 보내지 않음
  if (event.isComposing || event.shiftKey) return;
  event.preventDefault();
  send();
}

// 사용자가 위로 올려 읽는 중이면 따라 내려가지 않음
const page = document.documentElement;
const isAtEnd = () => page.scrollHeight - page.scrollTop - page.clientHeight < 80;
const scrollToEnd = () => nextTick(() => page.scrollTo(0, page.scrollHeight));
</script>

<template>
  <main class="chat">
    <p v-if="!chat.messages.length" class="empty">무엇이든 물어보세요.</p>
    <template v-for="(message, i) in chat.messages" :key="i">
      <h2 v-if="message.role === 'user'" class="question">{{ message.content }}</h2>
      <div v-else class="answer" data-testid="answer">{{ message.content }}</div>
    </template>
    <div v-if="answer" class="answer" data-testid="answer" :data-answer-id="answer.id" aria-busy="true">
      <template v-if="answer.text">{{ answer.text }}</template>
      <span v-else class="waiting" data-testid="waiting">답변을 준비하고 있습니다</span>
    </div>
  </main>

  <form class="composer" @submit.prevent="send">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="field">
      <textarea
        ref="input"
        v-model="draft"
        rows="1"
        aria-label="질문"
        placeholder="질문을 입력하세요"
        @keydown.enter="onEnter"
      ></textarea>
      <button :disabled="!canSend">보내기</button>
    </div>
  </form>
</template>
