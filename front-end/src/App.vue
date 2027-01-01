<script setup>
import { ref } from 'vue';
import ApiKeyForm from './ApiKeyForm.vue';
import ChatRoom from './ChatRoom.vue';
import { apiKey } from './storage.js';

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
  <ChatRoom v-if="key" :api-key="key" @unauthorized="leave" />
  <ApiKeyForm v-else :rejected="rejected" @enter="enter" />
</template>
