<script setup>
import ChatInput from '../components/ChatInput.vue';
import ChatMessages from '../components/ChatMessages.vue';
import { useChat } from '../composables/useChat.js';

const props = defineProps({ apiKey: { type: String, required: true } });
const emit = defineEmits(['unauthorized']);

const { messages, answer, draft, error, send } = useChat(props.apiKey, () => emit('unauthorized'));
</script>

<template>
  <ChatMessages :messages="messages" :answer="answer" />
  <ChatInput v-model="draft" :busy="!!answer" :error="error" @send="send" />
</template>
