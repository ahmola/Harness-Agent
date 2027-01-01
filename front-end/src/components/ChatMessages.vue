<script setup>
import { nextTick, onMounted, watch } from 'vue';

const props = defineProps({
  messages: { type: Array, required: true },
  answer: { type: Object, default: null }, // 받고 있는 답변 { id, text }
});

const page = document.documentElement;
const isAtEnd = () => page.scrollHeight - page.scrollTop - page.clientHeight < 80;
const scrollToEnd = () => nextTick(() => page.scrollTo(0, page.scrollHeight));

onMounted(scrollToEnd);
// 질문을 보내면 맨 아래로 내려감
watch(
  () => !!props.answer,
  (receiving) => receiving && scrollToEnd(),
);
// 답변이 늘어나면 따라 내려감. 사용자가 위로 올려 읽는 중이면 그대로 둠
watch(
  () => props.answer?.text,
  () => isAtEnd() && scrollToEnd(),
);
</script>

<template>
  <main class="chat">
    <p v-if="!messages.length" class="empty">무엇이든 물어보세요.</p>
    <template v-for="(message, i) in messages" :key="i">
      <h2 v-if="message.role === 'user'" class="question">{{ message.content }}</h2>
      <div v-else class="answer" data-testid="answer">{{ message.content }}</div>
    </template>
    <div v-if="answer" class="answer" data-testid="answer" :data-answer-id="answer.id" aria-busy="true">
      <template v-if="answer.text">{{ answer.text }}</template>
      <span v-else class="waiting" data-testid="waiting">답변을 준비하고 있습니다</span>
    </div>
  </main>
</template>
