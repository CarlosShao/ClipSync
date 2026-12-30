<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import QRCode from 'qrcode'
import { Link2, ExternalLink, QrCode, X, Copy } from 'lucide-vue-next'
import { useI18n } from '@/composables/useI18n'

const props = defineProps<{ url: string }>()
const emit = defineEmits<{ copyText: [text: string] }>()
const { tf } = useI18n()

const parsed = computed(() => {
  try {
    const u = new URL(props.url.trim())
    return { domain: u.hostname, rest: (u.pathname === '/' ? '' : u.pathname) + u.search }
  } catch {
    return { domain: props.url.trim(), rest: '' }
  }
})

const qrOpen = ref(false)
const qrDataUrl = ref('')
const qrLoading = ref(false)
let qrSeq = 0

async function toggleQr() {
  qrOpen.value = !qrOpen.value
  if (!qrOpen.value || qrDataUrl.value) return
  const seq = ++qrSeq
  qrLoading.value = true
  try {
    const dataUrl = await QRCode.toDataURL(props.url.trim(), { margin: 1, width: 180 })
    if (seq === qrSeq) qrDataUrl.value = dataUrl
  } catch {
    if (seq === qrSeq) qrOpen.value = false
  } finally {
    if (seq === qrSeq) qrLoading.value = false
  }
}

function openBrowser() {
  const url = props.url.trim()
  if (!url) return
  import('@/lib/tauri')
    .then((tauri) => tauri.openUrl(url))
    .catch(() => window.open(url, '_blank', 'noopener'))
}

onUnmounted(() => {
  qrSeq++
})
</script>

<template>
  <div class="link-rich" @click.stop>
    <div class="link-main">
      <span class="link-favicon"><Link2 :size="15" /></span>
      <div class="link-texts clip-text">
        <span class="link-domain">{{ parsed.domain }}</span>
        <span v-if="parsed.rest" class="link-path">{{ parsed.rest }}</span>
      </div>
      <div class="link-actions">
        <button
          type="button"
          class="pl-icon-btn"
          :title="tf('open_in_browser', '在浏览器打开')"
          @click.stop="openBrowser"
        >
          <ExternalLink :size="13" />
        </button>
        <button
          type="button"
          class="pl-icon-btn"
          :class="{ 'link-qr-on': qrOpen }"
          :title="tf('link_qr', '二维码')"
          @click.stop="toggleQr"
        >
          <QrCode :size="13" />
        </button>
      </div>
    </div>
    <Transition name="qr-pop">
      <div v-if="qrOpen" class="link-qr-pop" @click.stop>
        <div class="link-qr-head">
          <span>{{ tf('link_qr_hint', '手机扫码打开链接') }}</span>
          <button type="button" class="pl-icon-btn" :title="tf('close', '关闭')" @click.stop="qrOpen = false">
            <X :size="12" />
          </button>
        </div>
        <img v-if="qrDataUrl" :src="qrDataUrl" alt="QR Code" width="180" height="180" />
        <span v-else class="link-qr-loading">…</span>
        <button type="button" class="pl-btn pl-btn--sm" @click.stop="emit('copyText', url.trim())">
          <Copy :size="12" /> {{ tf('link_copy', '复制链接') }}
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.link-rich {
  position: relative;
  display: flex;
  flex-direction: column;
}
.link-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--clip-link, var(--accent)) 7%, transparent);
}
.link-favicon {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 7px;
  color: var(--clip-link, var(--accent));
  background: color-mix(in srgb, var(--clip-link, var(--accent)) 14%, transparent);
}
.link-texts {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  -webkit-line-clamp: 1;
  max-height: none;
}
.link-domain {
  font-family: var(--font-mono, monospace);
  font-weight: 600;
  font-size: 12.5px;
  color: var(--text-primary);
}
.link-path {
  font-family: var(--font-mono, monospace);
  font-size: 11.5px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
}
.link-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.link-qr-on {
  color: var(--accent);
  background: var(--accent-light);
}
.link-qr-pop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: var(--z-dropdown);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-pop);
}
.link-qr-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11px;
  color: var(--text-secondary);
}
.link-qr-pop img {
  border-radius: 6px;
  background: #fff;
}
.link-qr-loading {
  width: 180px;
  height: 180px;
  display: grid;
  place-items: center;
}
.qr-pop-enter-active,
.qr-pop-leave-active {
  transition:
    opacity 140ms var(--ease),
    transform 160ms var(--ease);
  transform-origin: top right;
}
.qr-pop-enter-from,
.qr-pop-leave-to {
  opacity: 0;
  transform: scale(0.95) translateY(-4px);
}
</style>
