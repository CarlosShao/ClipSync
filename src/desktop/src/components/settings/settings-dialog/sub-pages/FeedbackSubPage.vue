<script setup lang="ts">
import { useI18n } from '@/composables/useI18n'
import FeedbackDialog from '../FeedbackDialog.vue'

const { t } = useI18n()
const emit = defineEmits<{ back: [] }>()
</script>

<template>
  <div>
    <h3 class="sp-title">{{ t('fb_title') }}</h3>
    <p class="sp-desc">{{ t('fb_subpage_desc') }}</p>
    <!-- 与「关于 ClipSync → 发送反馈」复用同一个弹窗实现，避免多份表单/成功态不一致 -->
    <FeedbackDialog :open="true" @close="emit('back')" />
  </div>
</template>

<style scoped>
.sp-title {
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 4px;
}
.sp-desc {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 16px;
}
</style>
