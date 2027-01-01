<script setup>
import { ref } from 'vue';
import { checkKey } from '../api/chat.js';

const WRONG_KEY = 'API 키가 맞지 않습니다. 다시 확인해 주세요.';

const props = defineProps({ rejected: Boolean });
const emit = defineEmits(['enter']);

const key = ref('');
const checking = ref(false);
const error = ref(props.rejected ? WRONG_KEY : '');

async function submit() {
  const value = key.value.trim();
  if (!value || checking.value) return;
  checking.value = true;
  error.value = '';
  try {
    await checkKey(value);
    emit('enter', value);
  } catch (e) {
    error.value = e.status === 401 ? WRONG_KEY : '서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.';
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <main class="key-page">
    <form class="key-form" @submit.prevent="submit">
      <h1>Harness Chat</h1>
      <label for="api-key">API 키</label>
      <div class="field">
        <input
          id="api-key"
          v-model="key"
          type="password"
          autocomplete="off"
          autofocus
          :aria-invalid="!!error"
          aria-describedby="key-message"
        />
        <button :disabled="!key.trim() || checking">{{ checking ? '확인 중' : '시작하기' }}</button>
      </div>
      <p id="key-message" :class="error ? 'error' : 'hint'" role="status">
        {{ error || '키는 이 브라우저에만 저장됩니다.' }}
      </p>
    </form>
  </main>
</template>
