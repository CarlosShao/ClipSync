<script setup lang="ts">
import { useId } from 'vue'
import { X } from 'lucide-vue-next'
import MotionOverlay from './MotionOverlay.vue'

withDefaults(
  defineProps<{
    open: boolean
    title?: string
    maxWidth?: string
  }>(),
  { maxWidth: '480px' },
)
const emit = defineEmits<{ close: [] }>()
const titleId = `modal-title-${useId()}`
</script>

<template>
  <MotionOverlay
    :open="open"
    :max-width="maxWidth"
    :labelled-by="title ? titleId : undefined"
    backdrop-class="modal-backdrop"
    panel-class="modal-panel"
    @close="emit('close')"
  >
    <div v-if="title" class="modal-header">
      <span :id="titleId" class="modal-title-text">{{ title }}</span>
      <button type="button" class="btn-icon" aria-label="Close" @click="emit('close')">
        <X :size="16" />
      </button>
    </div>
    <div class="modal-body">
      <slot />
    </div>
    <div v-if="$slots.footer" class="modal-footer">
      <slot name="footer" />
    </div>
  </MotionOverlay>
</template>

<style>
.modal-backdrop {
  background: var(--bg-modal-overlay);
}
.modal-backdrop :deep(.modal-panel) {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.modal-backdrop .modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--border-default);
  flex-shrink: 0;
}
.modal-title-text {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.modal-body {
  padding: 24px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}
.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 14px 24px;
  border-top: 1px solid var(--border-default);
  flex-shrink: 0;
}
.btn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  background: transparent;
  border: none;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}
.btn-icon:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
</style>
