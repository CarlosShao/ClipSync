<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ChevronUp, RefreshCw, Database, Wifi, WifiOff } from 'lucide-vue-next'
import StatusMark from '@/components/fx/StatusMark.vue'
import { getQueueSize, flushQueue } from '@/utils/offlineQueue'
import { useSyncLog } from '@/composables/useSyncLog'
import { useI18n } from '@/composables/useI18n'

const { t, tf } = useI18n()

const props = withDefaults(
  defineProps<{
    wsConnected?: boolean
    wsRegistered?: boolean
  }>(),
  { wsConnected: false, wsRegistered: false },
)

const open = ref(false)
const queueSize = ref(0)
const flushing = ref(false)
const { events } = useSyncLog()
const recentLogs = computed(() => events.value.slice(0, 5))

const state = computed<'online' | 'reconnecting' | 'offline'>(() => {
  if (props.wsConnected && props.wsRegistered) return 'online'
  if (props.wsConnected) return 'reconnecting'
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline'
  return 'reconnecting'
})

const statusMark = computed(() =>
  state.value === 'online' ? 'done' : state.value === 'reconnecting' ? 'running' : 'failed',
)
const label = computed(() =>
  state.value === 'online'
    ? t('sync_status_online', '在线同步')
    : state.value === 'reconnecting'
      ? t('sync_status_reconnecting', '重连中')
      : t('sync_status_offline', '离线'),
)

function refreshQueue() {
  queueSize.value = getQueueSize()
}

async function retrySync() {
  if (flushing.value) return
  flushing.value = true
  try {
    await flushQueue()
  } finally {
    refreshQueue()
    flushing.value = false
  }
}

function goDataSettings() {
  const payload = { section: 'data' }
  try {
    sessionStorage.setItem('clipsync-pending-settings-section', JSON.stringify(payload))
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent('clipsync:open-settings-section', { detail: payload }))
  open.value = false
}

let timer: ReturnType<typeof setInterval> | null = null
function onFocus() {
  refreshQueue()
}
onMounted(() => {
  refreshQueue()
  timer = setInterval(refreshQueue, 10_000)
  window.addEventListener('focus', onFocus)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  window.removeEventListener('focus', onFocus)
})

function formatLogTime(ts: number) {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
</script>

<template>
  <div class="sync-dock">
    <Transition name="dock-pop">
      <div v-if="open" class="sync-dock-card" role="status" :aria-label="tf('sync_dock_aria', '同步状态详情')">
        <div class="sync-dock-row">
          <component :is="wsConnected ? Wifi : WifiOff" :size="14" />
          <span>{{
            tf('sync_dock_ws', 'WebSocket：{status}', {
              status: wsConnected
                ? wsRegistered
                  ? tf('sync_dock_ws_online', '已连接并注册')
                  : tf('sync_dock_ws_connecting', '已连接，注册中')
                : tf('sync_dock_ws_offline', '未连接（自动重连）'),
            })
          }}</span>
        </div>
        <div class="sync-dock-row">
          <span>{{ tf('sync_dock_queue', '离线队列：{n} 条待同步', { n: queueSize }) }}</span>
          <button type="button" class="sync-dock-btn" :disabled="flushing || queueSize === 0" @click="retrySync">
            <RefreshCw :size="12" :class="{ spin: flushing }" />
            {{ flushing ? tf('sync_dock_syncing', '同步中') : tf('sync_dock_sync_now', '立即同步') }}
          </button>
        </div>
        <div class="sync-dock-section">{{ tf('sync_dock_recent', '最近同步流水') }}</div>
        <ul v-if="recentLogs.length" class="sync-dock-logs">
          <li v-for="(item, i) in recentLogs" :key="`${item.ts}-${i}`">
            <span>{{ item.dir === 'up' ? '↑' : '↓' }} {{ item.kind }}{{ item.size ? ` · ${item.size}` : '' }}</span>
            <span class="sync-dock-time">{{ formatLogTime(item.ts) }}</span>
          </li>
        </ul>
        <p v-else class="sync-dock-empty">{{ tf('sync_dock_empty', '暂无同步流水') }}</p>
        <button type="button" class="sync-dock-link" @click="goDataSettings">
          <Database :size="13" /> {{ tf('sync_dock_storage', '存储与缓存设置') }}
        </button>
      </div>
    </Transition>

    <button type="button" class="sync-dock-pill" :aria-expanded="open" @click="open = !open">
      <StatusMark :status="statusMark" :size="16" />
      <span>{{ label }}</span>
      <span v-if="queueSize > 0" class="sync-dock-badge">{{ queueSize }}</span>
      <ChevronUp :size="12" class="sync-dock-chevron" :class="{ 'sync-dock-chevron--open': open }" />
    </button>
  </div>
</template>

<style scoped>
.sync-dock {
  /* 相对 .main-content 定位（而非 fixed 视口）：AI 侧栏展开/拖宽挤压内容区时，
     状态胶囊会随内容区右缘一起左移，不再压到 AI 发送按钮上。 */
  position: absolute;
  right: 16px;
  bottom: 14px;
  z-index: var(--z-sticky, 20);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.sync-dock > * {
  pointer-events: auto;
}
.sync-dock-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  /* 常驻胶囊去掉 backdrop-filter（WebView2 下每帧离屏模糊很吃 GPU），改用近实色底 */
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  box-shadow: var(--shadow-sm, 0 2px 8px rgba(0, 0, 0, 0.06));
  transition: border-color 0.15s, color 0.15s;
}
.sync-dock-pill:hover {
  color: var(--text-primary);
  border-color: var(--accent);
}
.sync-dock-badge {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent);
  font-size: 11px;
  line-height: 18px;
}
.sync-dock-chevron {
  transition: transform 0.18s var(--ease, ease);
}
.sync-dock-chevron--open {
  transform: rotate(180deg);
}
.sync-dock-card {
  width: 300px;
  padding: 12px 14px;
  border-radius: var(--radius-lg, 12px);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  box-shadow: var(--shadow-modal);
  font-size: 12px;
  color: var(--text-primary);
}
.dock-pop-enter-active,
.dock-pop-leave-active {
  transition: opacity 0.16s ease, transform 0.16s var(--ease, ease);
}
.dock-pop-enter-from,
.dock-pop-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}
.sync-dock-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.sync-dock-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--bg-hover);
  color: var(--text-primary);
  font-size: 11px;
  cursor: pointer;
}
.sync-dock-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.sync-dock-section {
  margin-top: 10px;
  margin-bottom: 6px;
  font-weight: 600;
  color: var(--text-secondary);
}
.sync-dock-logs {
  list-style: none;
  padding: 0;
  margin: 0 0 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sync-dock-logs li {
  display: flex;
  justify-content: space-between;
  color: var(--text-secondary);
}
.sync-dock-time {
  font-family: var(--font-mono, monospace);
  color: var(--text-tertiary);
}
.sync-dock-empty {
  margin: 0 0 8px;
  color: var(--text-tertiary);
}
.sync-dock-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.spin {
  animation: sync-spin 1s linear infinite;
}
@keyframes sync-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
