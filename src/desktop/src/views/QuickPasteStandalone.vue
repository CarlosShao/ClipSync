<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useClipboard } from '@/composables/useClipboard'
import { useI18n } from '@/composables/useI18n'
import { usePastePrediction } from '@/composables/usePastePrediction'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window'
import { api } from '@/api/client'
import { Search, Image as ImageIcon, FileText, ClipboardList, Pin, Link } from 'lucide-vue-next'
import QuickPasteSuggestions from '@/components/clipboard/QuickPasteSuggestions.vue'
import type { FrequentItem } from '@/api/clipboard'

const { t, tf } = useI18n()
const clip = useClipboard()
const prediction = usePastePrediction()
const suggestions = prediction.suggestions

const qpSearch = ref('')
const qpSelectedIndex = ref(0)
const expanded = ref(false)

type QpTypeFilter = 'all' | 'text' | 'image' | 'file' | 'link'
const qpTypeFilters = computed<{ v: QpTypeFilter; l: string }[]>(() => [
  { v: 'all', l: tf('filter_all', '全部') },
  { v: 'text', l: tf('type_text', '文本') },
  { v: 'image', l: tf('type_image', '图片') },
  { v: 'file', l: tf('type_file', '文件') },
  { v: 'link', l: tf('type_link', '链接') },
])
const qpTypeFilter = ref<QpTypeFilter>('all')

const PINNED_KEY = 'clipsync-qp-pinned'
const pinnedIds = ref<Set<string>>(new Set(JSON.parse(localStorage.getItem(PINNED_KEY) || '[]')))

function togglePin(id: string) {
  if (pinnedIds.value.has(id)) pinnedIds.value.delete(id)
  else pinnedIds.value.add(id)
  localStorage.setItem(PINNED_KEY, JSON.stringify([...pinnedIds.value]))
}

function isPinned(id: string) {
  return pinnedIds.value.has(id)
}

const COLLAPSED_W = 660
const COLLAPSED_H = 58
const EXPANDED_W = 660
const EXPANDED_H = 470
const DRAWER_TRANSITION_MS = 180

// 静默刷新（T3 并行期 silent 参数可能尚未在类型上声明，用宽类型兼容；返回 false 表示加载失败）
type SilentLoader = (opts?: { silent?: boolean; page?: number }) => Promise<boolean>
function silentLoad(): Promise<boolean> {
  const fn = clip.loadClipboardItems as unknown as SilentLoader
  return Promise.resolve(fn({ silent: true, page: 1 }))
}

let retryTimer: ReturnType<typeof setTimeout> | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null
let lastActivateRunAt = 0

async function refreshSilentWithRetry() {
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  try {
    const ok = await silentLoad()
    if (!ok) scheduleRetry()
  } catch {
    scheduleRetry()
  }
}

function scheduleRetry() {
  if (retryTimer) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    silentLoad().catch(() => {})
  }, 1200)
}

async function resizeWindowIfNeeded(width: number, height: number) {
  // 先比 CSS 逻辑尺寸，已一致则跳过 setSize，避免每次激活窗口尺寸跳变
  if (Math.abs(window.innerWidth - width) <= 2 && Math.abs(window.innerHeight - height) <= 2) return true
  try {
    await getCurrentWindow().setSize(new LogicalSize(width, height))
    return true
  } catch (e) {
    console.warn('[QP] JS API resize failed, fallback invoke:', e)
  }
  try {
    await invoke('resize_qp_window', { width, height })
    return true
  } catch (e2) {
    console.error('[QP] ALL resize methods failed:', e2)
    return false
  }
}

function focusSearch() {
  const el = document.querySelector('.qp-in') as HTMLInputElement | null
  el?.focus()
  el?.select()
}

async function runActivation(resetState: boolean) {
  const now = Date.now()
  // 同一次激活会并发触发 __qpActivate / focus / visibilitychange，800ms 内只执行一次有效刷新
  if (now - lastActivateRunAt < 800) {
    nextTick(() => focusSearch())
    return
  }
  lastActivateRunAt = now
  if (resetState) {
    qpSearch.value = ''
    qpSelectedIndex.value = 0
    expanded.value = false
    await resizeWindowIfNeeded(COLLAPSED_W, COLLAPSED_H)
  }
  nextTick(() => focusSearch())
  await refreshSilentWithRetry()
  prediction.load()
}

onMounted(() => {
  runActivation(true)
})

;(window as any).__qpActivate = () => {
  return runActivation(true)
}

function activateRefresh() {
  if (!document.hidden) runActivation(true)
}
function onVisibilityChange() {
  if (!document.hidden) activateRefresh()
}
window.addEventListener('focus', activateRefresh)
document.addEventListener('visibilitychange', onVisibilityChange)

async function expandDrawer() {
  if (expanded.value) return
  // 先让内部面板以固定展开尺寸渲染，再 rAF 调整原生窗口，避免先拉大透明窗再等 DOM 的空白闪
  expanded.value = true
  await nextTick()
  await new Promise<void>((r) => requestAnimationFrame(() => r()))
  await resizeWindowIfNeeded(EXPANDED_W, EXPANDED_H)
}

async function collapseAndClose(action: () => void = () => {}) {
  expanded.value = false
  action()
  await new Promise((r) => setTimeout(r, DRAWER_TRANSITION_MS))
  await resizeWindowIfNeeded(COLLAPSED_W, COLLAPSED_H)
  try {
    await getCurrentWindow().hide()
  } catch (e) {
    console.warn('[QP] hide failed:', e)
  }
}

function onFocus() {
  expandDrawer()
}

async function onBarMousedown(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (target.closest('.qp-in')) return
  try {
    await getCurrentWindow().startDragging()
  } catch (err) {
    console.warn('[QP] startDragging failed:', err)
  }
}

// 服务端防抖搜索：本地已有数据先即时过滤，远端返回后合并去重
const remoteItems = ref<any[]>([])
let searchSeq = 0
watch(qpSearch, (val) => {
  qpSelectedIndex.value = 0
  if (searchTimer) clearTimeout(searchTimer)
  const q = val.trim()
  if (!q) {
    remoteItems.value = []
    return
  }
  const seq = ++searchSeq
  searchTimer = setTimeout(async () => {
    try {
      const res = await api('GET', `/api/clipboard?search=${encodeURIComponent(q)}&limit=20`)
      if (seq !== searchSeq || !res.ok || !Array.isArray(res.data?.items)) return
      remoteItems.value = res.data.items.map((i: any) => ({
        ...i,
        type: i.type || i.contentType || 'text',
        content: i.content || i.contentPreview || '',
        timestamp: i.timestamp || (i.createdAt ? new Date(i.createdAt).getTime() : Date.now()),
      }))
    } catch {
      /* 本地过滤兜底 */
    }
  }, 200)
})

const filteredItems = computed(() => {
  const q = qpSearch.value.trim().toLowerCase()
  const base = remoteItems.value.length > 0 ? [...remoteItems.value, ...clip.items.value] : clip.items.value
  const seen = new Set<string>()
  let result: any[] = []
  for (const i of base) {
    if (!i?.id || seen.has(i.id)) continue
    seen.add(i.id)
    if (qpTypeFilter.value !== 'all' && i.type !== qpTypeFilter.value) continue
    if (
      q &&
      !String(i.content || '').toLowerCase().includes(q) &&
      !String(i.source || '').toLowerCase().includes(q)
    ) {
      continue
    }
    result.push(i)
  }
  result.sort((a, b) => {
    const aPin = pinnedIds.value.has(a.id) ? 1 : 0
    const bPin = pinnedIds.value.has(b.id) ? 1 : 0
    if (aPin !== bPin) return bPin - aPin
    return b.timestamp - a.timestamp
  })
  return result.slice(0, 12)
})

watch(
  () => filteredItems.value.length,
  (len) => {
    qpSelectedIndex.value = len === 0 ? 0 : Math.min(Math.max(0, qpSelectedIndex.value), len - 1)
  },
)

watch(qpTypeFilter, () => {
  qpSelectedIndex.value = 0
  if (expanded.value) resizeWindowIfNeeded(EXPANDED_W, EXPANDED_H)
})

async function selectItem(item: any) {
  await collapseAndClose(() => clip.copyItem(item))
}

function onSuggestionSelect(f: FrequentItem) {
  selectItem({
    id: f.id,
    type: f.contentType,
    content: f.contentPreview,
    preview: f.contentPreview,
    contentSize: f.contentSize,
    timestamp: new Date(f.createdAt).getTime(),
    source: '',
    isFavorite: false,
    isArchived: false,
  })
}
function closePopup() {
  collapseAndClose()
}

function handleKeydown(e: KeyboardEvent) {
  const list = filteredItems.value
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    qpSelectedIndex.value = list.length ? Math.min(qpSelectedIndex.value + 1, list.length - 1) : 0
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    qpSelectedIndex.value = Math.max(qpSelectedIndex.value - 1, 0)
  } else if (e.key === 'Enter' && list[qpSelectedIndex.value]) {
    e.preventDefault()
    selectItem(list[qpSelectedIndex.value])
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closePopup()
  }
}

onMounted(() => document.addEventListener('keydown', handleKeydown))
onUnmounted(() => {
  window.removeEventListener('focus', activateRefresh)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('keydown', handleKeydown)
  if (retryTimer) clearTimeout(retryTimer)
  if (searchTimer) clearTimeout(searchTimer)
  delete (window as any).__qpActivate
})

function timeAgo(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60000) return t('just_now')
  if (diff < 3600000) return Math.floor(diff / 60000) + t('m_ago')
  if (diff < 86400000) return Math.floor(diff / 3600000) + t('h_ago')
  return Math.floor(diff / 86400000) + t('d_ago')
}
function truncate(str: string, max: number): string {
  const s = String(str || '')
  return s.length > max ? s.slice(0, max) + '...' : s
}
</script>

<template>
  <div class="qp">
    <div class="qp-bar" :style="{ height: COLLAPSED_H + 'px' }" @mousedown="onBarMousedown">
      <Search :size="14" class="qp-ico" />
      <input v-model="qpSearch" type="text" :placeholder="t('search_ph')" class="qp-in" @focus="onFocus" />
      <span class="qp-esc">ESC</span>
    </div>

    <div class="qp-drp" :class="{ 'qp-drp--open': expanded }" :aria-hidden="!expanded">
      <div class="qp-drp-inner">
        <QuickPasteSuggestions :suggestions="suggestions" @select="onSuggestionSelect" />
        <div class="qp-filters">
          <button
            v-for="f in qpTypeFilters"
            :key="f.v"
            class="qp-filter-btn"
            :class="{ active: qpTypeFilter === f.v }"
            @click="qpTypeFilter = f.v"
          >
            {{ f.l }}
          </button>
        </div>
        <div class="qp-lst">
          <div
            v-for="(item, idx) in filteredItems"
            :key="item.id"
            :class="['qp-it', { on: idx === qpSelectedIndex }]"
            @click="selectItem(item)"
            @mouseenter="qpSelectedIndex = idx"
          >
            <img
              v-if="item.type === 'image' && (item.preview || item.content || '').startsWith('data:')"
              :src="item.preview || item.content"
              class="qp-thumb"
              alt=""
            />
            <span v-else class="qp-em">
              <ImageIcon v-if="item.type === 'image'" :size="14" />
              <FileText v-else-if="item.type === 'file'" :size="14" />
              <Link v-else-if="item.type === 'link'" :size="14" />
              <ClipboardList v-else :size="14" />
            </span>
            <span class="qp-tx">{{ truncate(item.content, 60) }}</span>
            <Pin :size="12" class="qp-pin" :class="{ pinned: isPinned(item.id) }" @click.stop="togglePin(item.id)" />
            <span class="qp-ag">{{ timeAgo(item.timestamp) }}</span>
          </div>
          <div v-if="filteredItems.length === 0" class="qp-no">{{ t('empty_title') }}</div>
        </div>
        <div class="qp-ft">
          <span>{{ filteredItems.length }} {{ t('items_c') }}</span>
          <span><kbd>&uarr;&darr;</kbd> {{ t('qp_navigate') }}</span>
          <span><kbd>&crarr;</kbd> {{ t('qp_copy') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.qp {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif);
  overflow: hidden;
  border-radius: 12px;
}
.qp-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 18px;
  cursor: grab;
  border-radius: 12px 12px 0 0;
  flex-shrink: 0;
  box-sizing: border-box;
  user-select: none;
}
.qp-bar:active {
  cursor: grabbing;
}
.qp-ico {
  color: var(--text-tertiary);
  flex-shrink: 0;
  pointer-events: none;
}
.qp-in {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14px;
  color: var(--text-primary);
  min-width: 0;
  cursor: text;
  pointer-events: auto;
}
.qp-in::placeholder {
  color: var(--text-tertiary);
}
.qp-esc {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-tertiary);
  background: var(--bg-hover);
  border-radius: 4px;
  padding: 2px 6px;
  font-family: var(--font-mono, monospace);
  flex-shrink: 0;
  pointer-events: none;
}
.qp-drp {
  flex: 1;
  min-height: 0;
  max-height: 0;
  opacity: 0;
  overflow: hidden;
  transition:
    max-height 180ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 180ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.qp-drp--open {
  max-height: 412px;
  opacity: 1;
}
.qp-drp-inner {
  height: 412px;
  display: flex;
  flex-direction: column;
  border-radius: 0 0 12px 12px;
}
@media (prefers-reduced-motion: reduce) {
  .qp-drp {
    transition: opacity 60ms linear;
  }
}
.qp-filters {
  display: flex;
  gap: 4px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--border-subtle, rgba(128, 128, 128, 0.12));
}
.qp-filter-btn {
  font-size: 11px;
  padding: 3px 10px;
  border-radius: 10px;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}
.qp-filter-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.qp-filter-btn.active {
  color: var(--accent);
  background: var(--accent-light, rgba(99, 102, 241, 0.1));
  font-weight: 600;
}
.qp-lst {
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
}
.qp-it {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 18px;
  cursor: pointer;
  transition: background-color 160ms var(--ease), border-color 160ms var(--ease);
  border-left: 3px solid transparent;
}
.qp-it:hover {
  background: var(--bg-hover);
}
.qp-it.on {
  background: var(--accent-light, var(--bg-selected, var(--bg-hover)));
  border-left-color: var(--accent);
}
.qp-em {
  flex-shrink: 0;
  width: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-tertiary);
}
.qp-thumb {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 4px;
  object-fit: cover;
  border: 1px solid var(--border-subtle, rgba(128, 128, 128, 0.15));
}
.qp-tx {
  flex: 1;
  font-family: var(--font-content);
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.qp-pin {
  flex-shrink: 0;
  color: var(--text-tertiary);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
.qp-it:hover .qp-pin {
  opacity: 0.5;
}
.qp-pin:hover {
  opacity: 1 !important;
  color: var(--accent);
}
.qp-pin.pinned {
  opacity: 1;
  color: var(--accent);
}
.qp-ag {
  font-size: 11px;
  color: var(--text-tertiary);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.qp-no {
  padding: 24px;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
  animation: qp-fade-in 180ms ease;
}
@keyframes qp-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
.qp-ft {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 7px 18px 8px;
  font-size: 11px;
  color: var(--text-tertiary);
  border-top: 1px solid var(--border-subtle, rgba(128, 128, 128, 0.12));
  flex-shrink: 0;
}
.qp-ft span:first-child {
  margin-right: auto;
  font-weight: 600;
  color: var(--text-secondary);
}
.qp-ft kbd {
  font-size: 10px;
  background: var(--bg-hover);
  border-radius: 4px;
  padding: 0 4px;
  line-height: 1.6;
  font-family: var(--font-mono, monospace);
  color: var(--text-secondary);
}
:global(html.qp-mode),
:global(html.qp-mode body) {
  background: var(--bg-surface) !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
}
</style>
