<script setup lang="ts">
import { ref, computed, watch, nextTick, onUnmounted } from 'vue'
import { useClipboard } from '@/composables/useClipboard'
import { useI18n } from '@/composables/useI18n'
import { api } from '@/api/client'
import { Search, Image as ImageIcon, FileText, ClipboardList } from 'lucide-vue-next'

const props = withDefaults(defineProps<{ open: boolean }>(), { open: false })
const emit = defineEmits<{ close: []; 'new-clip': [] }>()

const { t } = useI18n()
const clip = useClipboard()

const qpSearch = ref('')
const qpSelectedIndex = ref(0)
const qpInputRef = ref<HTMLInputElement | null>(null)
const remoteItems = ref<any[]>([])
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

function normalizeRemote(i: any) {
  return {
    ...i,
    type: i.type || i.contentType || 'text',
    content: i.content || i.contentPreview || '',
    timestamp: i.timestamp || (i.createdAt ? new Date(i.createdAt).getTime() : Date.now()),
  }
}

const filteredItems = computed(() => {
  const q = qpSearch.value.trim().toLowerCase()
  const base = remoteItems.value.length > 0 ? [...remoteItems.value, ...clip.items.value] : clip.items.value
  const seen = new Set<string>()
  const merged: any[] = []
  for (const item of base) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  const result = q
    ? merged.filter((i) => String(i.content || '').toLowerCase().includes(q))
    : merged
  return result.slice(0, 10)
})

watch(filteredItems, (list) => {
  qpSelectedIndex.value = list.length === 0 ? 0 : Math.min(Math.max(0, qpSelectedIndex.value), list.length - 1)
})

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
      const res = await api('GET', `/api/clipboard?search=${encodeURIComponent(q)}&limit=10`)
      if (seq !== searchSeq) return
      if (res.ok && Array.isArray(res.data?.items)) {
        remoteItems.value = res.data.items.map(normalizeRemote)
      }
    } catch {
      /* 本地过滤仍可用 */
    }
  }, 200)
})

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return
    qpSelectedIndex.value = 0
    await nextTick()
    qpInputRef.value?.focus()
  },
)

function selectItem(item: any) {
  clip.copyItem(item)
  emit('close')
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
    emit('close')
  }
}

onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer)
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
  <Teleport to="body">
    <Transition name="qp-fade">
      <div v-if="open" class="qp-overlay" @click.self="emit('close')" @keydown="handleKeydown">
        <div class="qp-panel" role="dialog" aria-modal="true">
          <div class="qp-search">
            <Search :size="16" style="color: var(--text-tertiary)" />
            <input
              ref="qpInputRef"
              v-model="qpSearch"
              type="text"
              :placeholder="t('search_ph')"
              class="qp-search-input"
            />
            <kbd class="qp-kbd">ESC</kbd>
          </div>
          <div class="qp-list">
            <div
              v-for="(item, idx) in filteredItems"
              :key="item.id"
              :class="['qp-item', { sel: idx === qpSelectedIndex }]"
              @click="selectItem(item)"
              @mouseenter="qpSelectedIndex = idx"
            >
              <span class="qp-type-indicator">
                <ImageIcon v-if="item.type === 'image'" :size="15" />
                <FileText v-else-if="item.type === 'file'" :size="15" />
                <ClipboardList v-else :size="15" />
              </span>
              <span class="qp-text">{{ truncate(item.content, 50) }}</span>
              <span class="qp-time">{{ timeAgo(item.timestamp) }}</span>
            </div>
            <div v-if="filteredItems.length === 0" class="qp-empty">
              <span style="font-size: 13px; color: var(--text-tertiary)">{{ t('empty_title') }}</span>
            </div>
          </div>
          <div class="qp-footer">
            <span class="qp-count">{{ filteredItems.length }} {{ t('items_c') }}</span>
            <button type="button" class="qp-new-btn" @click="emit('new-clip')">{{ t('new_clip') }}</button>
            <span class="kbd-pair"><kbd>↑↓</kbd> {{ t('qp_navigate') }}</span>
            <span class="kbd-pair"><kbd>↵</kbd> {{ t('qp_copy') }}</span>
            <span class="kbd-pair"><kbd>ESC</kbd> {{ t('qp_close') }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.qp-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-toast);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 18vh;
  background: var(--bg-modal-overlay);
}
.qp-panel {
  width: 560px;
  max-width: 92vw;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
}
.qp-fade-enter-active,
.qp-fade-leave-active {
  transition: opacity 0.18s var(--ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.qp-fade-enter-active .qp-panel,
.qp-fade-leave-active .qp-panel {
  transition: transform 0.2s var(--ease, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.18s ease;
}
.qp-fade-enter-from,
.qp-fade-leave-to {
  opacity: 0;
}
.qp-fade-enter-from .qp-panel,
.qp-fade-leave-to .qp-panel {
  opacity: 0;
  transform: translateY(-10px);
}
@media (prefers-reduced-motion: reduce) {
  .qp-fade-enter-active .qp-panel,
  .qp-fade-leave-active .qp-panel {
    transition: opacity 0.08s linear;
  }
  .qp-fade-enter-from .qp-panel,
  .qp-fade-leave-to .qp-panel {
    transform: none;
  }
}
.qp-search {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-default);
}
.qp-search-input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14px;
  font-family: inherit;
  color: var(--text-primary);
}
.qp-search-input::placeholder {
  color: var(--text-tertiary);
}
.qp-kbd {
  font-size: 10px;
  color: var(--text-tertiary);
  background: var(--bg-hover);
  border: 1px solid var(--border-default);
  border-bottom-width: 2px;
  border-radius: 5px;
  padding: 1px 5px;
}
.qp-list {
  max-height: 300px;
  overflow-y: auto;
}
.qp-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  cursor: pointer;
  border-left: 2.5px solid transparent;
  transition: background-color 160ms var(--ease), border-color 160ms var(--ease);
}
.qp-item:hover,
.qp-item.sel {
  background: var(--accent-light);
  border-left-color: var(--accent);
}
.qp-type-indicator {
  flex-shrink: 0;
  display: inline-flex;
  color: var(--text-tertiary);
}
.qp-text {
  flex: 1;
  font-family: var(--font-content);
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.qp-time {
  font-family: var(--font-content);
  font-size: 10.5px;
  color: var(--text-tertiary);
  flex-shrink: 0;
}
.qp-empty {
  padding: 24px;
  text-align: center;
}
.qp-footer {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 16px;
  border-top: 1px solid var(--border-default);
  font-size: 11px;
  color: var(--text-tertiary);
}
.qp-count {
  margin-right: auto;
  font-weight: 500;
  color: var(--text-secondary);
}
.qp-new-btn {
  border: 1px solid var(--border-default);
  background: var(--bg-hover);
  color: var(--accent);
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
}
.kbd-pair {
  display: flex;
  align-items: center;
  gap: 4px;
}
.qp-footer kbd {
  font-size: 10px;
  background: var(--bg-hover);
  border: 1px solid var(--border-default);
  border-radius: 3px;
  padding: 1px 4px;
  font-family: var(--font-mono, monospace);
}
</style>
