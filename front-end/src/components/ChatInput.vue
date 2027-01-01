<script setup>
import { onMounted, ref } from 'vue';

const draft = defineModel({ type: String, required: true });
defineProps({ busy: Boolean, error: { type: String, default: '' } });
const emit = defineEmits(['send']);

const input = ref(null);
onMounted(() => input.value.focus());

function onEnter(event) {
  // 한글을 조합하는 중의 Enter는 글자를 확정하는 것이므로 보내지 않음
  if (event.isComposing || event.shiftKey) return;
  event.preventDefault();
  emit('send');
}
</script>

<template>
  <form class="composer" @submit.prevent="emit('send')">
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
      <button :disabled="!draft.trim() || busy">보내기</button>
    </div>
  </form>
</template>
