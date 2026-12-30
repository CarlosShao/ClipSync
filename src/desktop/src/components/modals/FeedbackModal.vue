<script setup lang="ts">
import FeedbackDialog from '@/components/settings/settings-dialog/FeedbackDialog.vue'

defineProps<{ showModalType: string }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <!-- 统一复用真实的反馈工单弹窗，避免历史占位实现与服务端契约不一致 -->
  <FeedbackDialog :open="showModalType === 'feedback'" @close="emit('close')" />
</template>
