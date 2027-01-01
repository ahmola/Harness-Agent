<script setup>
import { ref } from 'vue';
import { apiKey } from './utils/storage.js';
import ApiKeyView from './views/ApiKeyView.vue';
import ChatView from './views/ChatView.vue';

const key = ref(apiKey.load());
const rejected = ref(false);

function enter(value) {
  apiKey.save(value);
  key.value = value;
}

// 쓰던 키가 더 이상 맞지 않음 (게이트웨이의 키를 바꾼 경우)
function leave() {
  apiKey.clear();
  key.value = null;
  rejected.value = true;
}
</script>

<template>
  <ChatView v-if="key" :api-key="key" @unauthorized="leave" />
  <ApiKeyView v-else :rejected="rejected" @enter="enter" />
</template>
