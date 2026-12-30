<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Smartphone, Monitor, Laptop, Send } from 'lucide-vue-next'
import MotionOverlay from '@/components/ui/MotionOverlay.vue'
import { useClipboard, type ClipItem } from '@/composables/useClipboard'
import { useDevice } from '@/composables/useDevice'
import { sendClipboardToDevice, sendingDirect } from '@/composables/useDirectSend'
import { useSonner } from '@/composables/useSonner'
import { useI18n } from '@/composables/useI18n'

const props = defineProps<{ open: boolean; item: ClipItem | null }>()
const emit = defineEmits<{ close: [] }>()

const { t, tf, currentLang } = useI18n()
const toast = useSonner()
const deviceStore = useDevice()
const selectedId = ref('')

const onlineOthers = computed(() => {
  const myId = localStorage.getItem('clipsync-device-id') || ''
  return deviceStore.devices.value.filter((d) => d.online && d.id !== myId)
})

watch(
  () => props.open,
  (open) => {
    if (open) {
      selectedId.value = ''
      void deviceStore.loadDevices()
    }
  },
)

function iconFor(type?: string) {
  if (type === 'mobile' || type === 'android' || type === 'ios') return Smartphone
  if (type === 'laptop') return Laptop
  return Monitor
}

async function confirmSend() {
  if (!props.item || !selectedId.value || sendingDirect.value) return
  const res = await sendClipboardToDevice(props.item, selectedId.value)
  if (res.ok) {
    toast.show(tf('direct_send_ok', '已发送到目标设备'), 'success')
    emit('close')
  } else {
    const offline = /offline/i.test(res.error || '')
    toast.show(
      offline
        ? tf('direct_send_offline', '目标设备当前未实时在线，请稍后重试（内容已同步在云端）')
        : tf('direct_send_fail', '发送失败：{err}', { err: res.error || '' }),
      'error',
    )
  }
}
</script>

<template>
  <MotionOverlay :open="open" @close="emit('close')">
    <div class="send-dev-card" role="dialog" aria-modal="true">
      <h3 class="send-dev-title">{{ tf('send_to_device', currentLang === 'en' ? 'Send to device…' : '发送到设备…') }}</h3>
      <p class="send-dev-sub">
        {{ tf('send_to_device_sub', currentLang === 'en' ? 'Push to an online device; recipient confirms before writing to clipboard.' : '推送给当前在线的另一台设备，对方确认后再写入剪贴板。') }}
      </p>
      <div v-if="onlineOthers.length === 0" class="send-dev-empty">
        {{ tf('no_other_online_devices', currentLang === 'en' ? 'No other devices online right now' : '当前没有其它在线设备') }}
      </div>
      <div v-else class="send-dev-list">
        <button
          v-for="d in onlineOthers"
          :key="d.id"
          type="button"
          class="send-dev-opt"
          :class="{ active: selectedId === d.id }"
          @click="selectedId = d.id"
        >
          <component :is="iconFor(d.type)" :size="16" />
          <span class="send-dev-name">{{ d.name }}</span>
          <span class="send-dev-dot" />
        </button>
      </div>
      <div class="send-dev-footer">
        <button type="button" class="sd-btn" @click="emit('close')">{{ t('cancel_btn') }}</button>
        <button
          type="button"
          class="sd-btn sd-btn--primary"
          :disabled="!selectedId || sendingDirect"
          @click="confirmSend"
        >
          <Send :size="13" />
          <span>{{ tf('send_action', currentLang === 'en' ? 'Send' : '发送') }}</span>
        </button>
      </div>
    </div>
  </MotionOverlay>
</template>

<style scoped>
.send-dev-card {
  width: 420px;
  max-width: 92vw;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-modal);
  padding: 22px;
}
.send-dev-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}
.send-dev-sub {
  margin: 6px 0 14px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.send-dev-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--text-tertiary);
  background: var(--bg-hover);
  border-radius: var(--radius-sm);
}
.send-dev-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}
.send-dev-opt {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 160ms var(--ease), border-color 160ms var(--ease), color 160ms var(--ease);
}
.send-dev-opt:hover {
  background: var(--bg-hover);
}
.send-dev-opt.active {
  border-color: var(--accent);
  background: var(--accent-light);
  color: var(--accent);
}
.send-dev-name {
  flex: 1;
  text-align: left;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}
.send-dev-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--success);
}
.send-dev-footer {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.sd-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
}
.sd-btn--primary {
  background: var(--accent);
  color: var(--accent-fg, var(--text-inverse));
  border-color: transparent;
}
.sd-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
