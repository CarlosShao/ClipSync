<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/composables/useI18n'
import MotionOverlay from '@/components/ui/MotionOverlay.vue'

type BtnVariant = 'default' | 'outline' | 'destructive'

interface Props {
  open: boolean
  title?: string
  message?: string
  confirmText?: string
  cancelText?: string
  confirmVariant?: BtnVariant
  secondaryText?: string
  secondaryVariant?: BtnVariant
}

const props = withDefaults(defineProps<Props>(), {
  title: '',
  message: '',
  confirmText: '',
  cancelText: '',
  confirmVariant: 'destructive',
  secondaryText: '',
  secondaryVariant: 'outline',
})

const { t } = useI18n()
const confirmLabel = computed(() => props.confirmText || t('confirm', '确认'))
const cancelLabel = computed(() => props.cancelText || t('cancel', '取消'))

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: []
  cancel: []
  secondary: []
}>()

function onConfirm() {
  emit('confirm')
  emit('update:open', false)
}

function onCancel() {
  emit('cancel')
  emit('update:open', false)
}

function onSecondary() {
  emit('secondary')
  emit('update:open', false)
}
</script>

<template>
  <MotionOverlay
    :open="open"
    max-width="420px"
    :aria-label="title || undefined"
    backdrop-class="confirm-dialog-overlay"
    panel-class="confirm-dialog"
    @close="onCancel"
  >
    <h3 v-if="title" class="confirm-dialog-title">{{ title }}</h3>
    <p v-if="message" class="confirm-dialog-message">{{ message }}</p>
    <div class="confirm-dialog-actions">
      <Button variant="outline" size="default" class="min-w-[100px] rounded-md" @click="onCancel">{{ cancelLabel }}</Button>
      <Button
        v-if="secondaryText"
        :variant="secondaryVariant"
        size="default"
        class="min-w-[100px] rounded-md"
        @click="onSecondary"
        >{{ secondaryText }}</Button
      >
      <Button :variant="confirmVariant" size="default" class="min-w-[100px] rounded-md" @click="onConfirm">{{
        confirmLabel
      }}</Button>
    </div>
  </MotionOverlay>
</template>

<style>
.confirm-dialog {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-xl);
  padding: 28px;
  width: 100%;
  box-shadow: var(--shadow-modal);
}
.confirm-dialog-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 8px;
}
.confirm-dialog-message {
  font-size: 14px;
  color: var(--text-primary);
  line-height: 1.6;
  margin-bottom: 28px;
  white-space: pre-line;
}
.confirm-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
</style>
