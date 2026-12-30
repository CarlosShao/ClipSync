<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useClipboard } from '@/composables/useClipboard'
import { useI18n } from '@/composables/useI18n'
import { usePastePrediction } from '@/composables/usePastePrediction'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window'
import { Search, Image as ImageIcon, FileText, ClipboardList, Pin, Link, Filter } from 'lucide-vue-next'
import QuickPasteSuggestions from '@/components/clipboard/QuickPasteSuggestions.vue'
import type { FrequentItem } from '@/api/clipboard'

const { t, tf } = useI18n()
const clip = useClipboard()
const prediction = usePastePrediction()
const suggestions = prediction.suggestions

const qpSearch = ref('')
const qpSelectedIndex = ref(0)
const expanded = ref(false)

// 类型筛选：标签走 i18n（C5）
type QpTypeFilter = 'all' | 'text' | 'image' | 'file' | 'link'
const qpTypeFilters = computed<{ v: QpTypeFilter; l: string }[]>(() => [
  { v: 'all', l: tf('filter_all', '全部') },
  { v: 'text', l: tf('type_text', '文本') },
  { v: 'image', l: tf('type_image', '图片') },
  { v: 'file', l: tf('type_file', '文件') },
  { v: 'link', l: tf('type_link', '链接') },
])
const qpTypeFilter = ref<QpTypeFilter>('all')

// Pinned items (stored in localStorage)
const PINNED_KEY = 'clipsync-qp-pinned'
const pinnedIds = ref<Set<string>>(new Set(JSON.parse(localStorage.getItem(PINNED_KEY) || '[]')))

function togglePin(id: string) {
  if (pinnedIds.value.has(id)) {
    pinnedIds.value.delete(id)
  } else {
    pinnedIds.value.add(id)
  }
  localStorage.setItem(PINNED_KEY, JSON.stringify([...pinnedIds.value]))
}

function isPinned(id: string) {
  return pinnedIds.value.has(id)
}

// ── Window dimensions ──
const COLLAPSED_W = 660
const COLLAPSED_H = 58
const EXPANDED_W = 660
const EXPANDED_H = 470

onMounted(async () => {
  // QP 窗口只作为"查看/粘贴"面板，绝不启动剪贴板监控捕获。
  // 捕获由主窗口（独立 webview 上下文）独占：Rust 的 clipboard-changed 是全局广播，
  // 若 QP 也 startPolling，两个 webview 各自入队上传 → 文本/链接/图片无条件重复。
  // 这里仅从服务端拉取历史供展示与粘贴，自身复制条目时由 copyItem 的跳过窗口去重。
  clip.refresh()
  prediction.load()
  await nextTick()
  setTimeout(() => focusSearch(), 80)
})

function focusSearch() {
  const el = document.querySelector('.qp-in') as HTMLInputElement | null
  el?.focus()
  el?.select()
}

;(window as any).__qpActivate = async () => {
  qpSearch.value = ''
  qpSelectedIndex.value = 0
  expanded.value = false
  // 面板改为"隐藏/显示"复用同一窗口实例（不再销毁重建），重新显示时必须
  // 把窗口尺寸复位到收起态：上次可能停留在展开尺寸（470px 高）
  getCurrentWindow()
    .setSize(new LogicalSize(COLLAPSED_W, COLLAPSED_H))
    .catch((e) => console.warn('[QP] reset size failed:', e))
  nextTick(() => focusSearch())
  try {
    const ok = await clip.refresh()
    // 一次拉取偶发不落请求/失败时自动补一发，避免"第二次打开列表是旧的，
    // 要等几秒或点一下输入框才出现新数据"
    if (!ok)
      setTimeout(() => {
        clip.refresh().catch(() => {})
      }, 1200)
  } catch (e) {
    console.warn('[QP] activate refresh failed:', e)
    setTimeout(() => {
      clip.refresh().catch(() => {})
    }, 1200)
  }
  prediction.load()
}

// 复用窗口后，隐藏期间数据会变旧：重新获得焦点 / 由隐藏转可见时强制刷新。
// （eval 的 __qpActivate 偶发不落请求，这里是保证"第一时间看到新列表"的兜底）
let lastQpActivateAt = 0
function activateRefresh() {
  const now = Date.now()
  if (now - lastQpActivateAt < 600) return
  lastQpActivateAt = now
  ;(window as any).__qpActivate?.()
}
window.addEventListener('focus', activateRefresh)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) activateRefresh()
})
onUnmounted(() => {
  window.removeEventListener('focus', activateRefresh)
  document.removeEventListener('visibilitychange', activateRefresh)
})

// ── Expand: resize window FIRST, then reveal drawer ──
async function expandDrawer() {
  if (expanded.value) return
  let resized = false

  // Method 1: Tauri JS API
  try {
    const win = getCurrentWindow()
    await win.setSize(new LogicalSize(EXPANDED_W, EXPANDED_H))
    resized = true
  } catch (e) {
    console.warn('[QP] JS API resize failed:', e)
  }

  // Method 2: Fallback via Rust invoke
  if (!resized) {
    try {
      await invoke('resize_qp_window', { width: EXPANDED_W, height: EXPANDED_H })
      resized = true
    } catch (e2) {
      console.error('[QP] ALL resize methods failed:', e2)
    }
  }

  // Reveal drawer AFTER window resize so it isn't clipped by the collapsed window
  expanded.value = true
}

async function collapseAndClose(action: () => void = () => {}) {
  expanded.value = false
  action()
  await new Promise((r) => setTimeout(r, 200))
  // 面板窗口现在常驻（隐藏/显示复用），选完条目只收起+隐藏，绝不 close：
  // Tauri v2 里销毁 webview 与主线程事件泵竞态，会把整个应用卡死
  // （旧注释 "native window.close() crashes the webview" 即此问题）
  try {
    const win = getCurrentWindow()
    await win.setSize(new LogicalSize(COLLAPSED_W, COLLAPSED_H))
    await win.hide()
  } catch (e) {
    console.warn('[QP] collapse+hide failed:', e)
  }
}

// ── Input focus triggers expansion ──
function onFocus() {
  expandDrawer()
}

// ── Drag: explicit startDragging() on bar mousedown ──
async function onBarMousedown(e: MouseEvent) {
  // Only initiate drag if clicking the bar itself (not the input)
  const target = e.target as HTMLElement
  if (target.closest('.qp-in')) return // let input handle normally

  try {
    await getCurrentWindow().startDragging()
  } catch (err) {
    console.warn('[QP] startDragging failed:', err)
  }
}

const filteredItems = computed(() => {
  let result = clip.items.value
  // Type filter
  if (qpTypeFilter.value !== 'all') {
    result = result.filter((i) => i.type === qpTypeFilter.value)
  }
  // Search filter
  if (qpSearch.value.trim()) {
    const q = qpSearch.value.toLowerCase()
    result = result.filter((i) => i.content.toLowerCase().includes(q) || (i.source || '').toLowerCase().includes(q))
  }
  // Pinned items first, then by timestamp
  result.sort((a, b) => {
    const aPin = pinnedIds.value.has(a.id) ? 1 : 0
    const bPin = pinnedIds.value.has(b.id) ? 1 : 0
    if (aPin !== bPin) return bPin - aPin
    return b.timestamp - a.timestamp
  })
  return result.slice(0, 12)
})

async function selectItem(item: any) {
  await collapseAndClose(() => clip.copyItem(item))
}

// 智能建议项 → ClipItem（content 用 preview 作为初值，copyItem 会按需拉取完整内容）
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
    qpSelectedIndex.value = Math.min(qpSelectedIndex.value + 1, list.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    qpSelectedIndex.value = Math.max(qpSelectedIndex.value - 1, 0)
  } else if (e.key === 'Enter' && list[qpSelectedIndex.value]) {
    e.preventDefault()
    selectItem(list[qpSelectedIndex.value])
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closePopup()
  }
}

onMounted(() => document.addEventListener('keydown', handleKeydown))
onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
  delete (window as any).__qpActivate
})

function timeAgo(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60000) return t('just_now')
  if (diff < 3600000) return Math.floor(diff / 60000) + t('m_ago')
  if (diff < 86400000) return Math.floor(diff / 3600000) + t('d_ago')
  return Math.floor(diff / 86400000) + t('d_ago')
}
function truncate(str: string, max: number): string {
  return str.length > max ? str.slice(0, max) + '...' : str
}
</script>

<template>
  <!-- ROOT = card surface -->
  <div class="qp">
    <!-- Search bar — drag handle (explicit mousedown handler) -->
    <div class="qp-bar" :style="{ height: COLLAPSED_H + 'px' }" @mousedown="onBarMousedown">
      <Search :size="14" class="qp-ico" />
      <input v-model="qpSearch" type="text" :placeholder="t('search_ph')" class="qp-in" @focus="onFocus" />
      <span class="qp-esc">ESC</span>
    </div>

    <!-- Results drawer — slides down on focus -->
    <Transition name="dr">
      <div v-show="expanded" class="qp-drp">
        <!-- Smart suggestions (frequently-used, decay-weighted) -->
        <QuickPasteSuggestions :suggestions="suggestions" @select="onSuggestionSelect" />
        <!-- Type filter bar -->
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
              v-if="item.type === 'image' && (item.preview || item.content).startsWith('data:')"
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
          <!-- 文案必须与实际行为一致（决策 D2：本期不做自动粘贴，回车只写入剪贴板） -->
          <span><kbd>&crarr;</kbd> {{ t('qp_copy') }}</span>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* ── Root: fills entire Tauri window ── */
.qp {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  overflow: hidden;
  border-radius: 12px;
}

/* ── Search bar / drag handle ── */
.qp-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 18px;
  cursor: grab;
  border-radius: 12px 12px 0 0;
  flex-shrink: 0;
  box-sizing: border-box;
  -webkit-user-select: none;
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
  color: var(--text-muted, var(--text-tertiary));
  background: var(--bg-hover);
  border-radius: 4px;
  padding: 2px 6px;
  font-family: 'SF Mono', SFMono-Regular, Consolas, monospace;
  flex-shrink: 0;
  pointer-events: none;
}

/* ── Drawer (results) ── */
.qp-drp {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-radius: 0 0 12px 12px;
}

/* Vue Transition: slide-down drawer animation */
.dr-enter-active {
  transition: all 0.28s cubic-bezier(0.16, 1, 0.3, 1);
  overflow: hidden;
}
.dr-leave-active {
  transition: all 0.2s ease-in;
  overflow: hidden;
}
.dr-enter-from {
  opacity: 0;
  max-height: 0;
  transform: translateY(-10px);
}
.dr-enter-to {
  opacity: 1;
  max-height: 420px;
  transform: translateY(0);
}
.dr-leave-from {
  opacity: 1;
  max-height: 420px;
  transform: translateY(0);
}
.dr-leave-to {
  opacity: 0;
  max-height: 0;
  transform: translateY(-10px);
}

/* Type filter bar */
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
  transition: all 0.15s;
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

/* Scrollable list */
.qp-lst {
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
.qp-lst::-webkit-scrollbar {
  width: 3px;
}
.qp-lst::-webkit-scrollbar-track {
  background: transparent;
}
.qp-lst::-webkit-scrollbar-thumb {
  background: var(--border-subtle, rgba(128, 128, 128, 0.25));
  border-radius: 2px;
}

/* Item row */
.qp-it {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 18px;
  cursor: pointer;
  transition: background 0.08s;
  border-left: 3px solid transparent;
}
.qp-it:hover {
  background: var(--bg-hover);
}
.qp-it.on {
  background: var(--bg-selected, var(--bg-hover));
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
  font-family: var(--font-content);
  font-variant-numeric: tabular-nums;
}
.qp-no {
  padding: 24px;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
}

/* Footer */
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
  font-family: 'SF Mono', SFMono-Regular, Consolas, monospace;
  color: var(--text-secondary);
}

/* QP mode: body/html bg matches card */
:global(html.qp-mode),
:global(html.qp-mode body) {
  background: var(--bg-surface) !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
}
</style>
