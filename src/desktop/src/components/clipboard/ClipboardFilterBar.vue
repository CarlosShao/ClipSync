<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useI18n } from '@/composables/useI18n'
import { useClipboard } from '@/composables/useClipboard'
import { useSearchHistory } from '@/composables/useSearchHistory'
import Button from '@/components/ui/button/Button.vue'
import Input from '@/components/ui/input/Input.vue'
import SearchHistoryDropdown from './SearchHistoryDropdown.vue'
import { Search, Filter, Trash2, ArchiveRestore, X, Sparkles, Star } from 'lucide-vue-next'

const props = defineProps<{ isArchive: boolean; showFilterPanel: boolean }>()
const emit = defineEmits<{
  'toggle-filter-panel': []
  'batch-delete': []
  'batch-unarchive': []
  'batch-ai-suggest': []
  'batch-favorite': []
}>()

const { t } = useI18n()
const clip = useClipboard()
const sh = useSearchHistory()

// 历史下拉显隐：聚焦显示、失焦延迟关闭（确保下拉项 mousedown 先触发）
const showHistory = ref(false)

// Filter options for segmented control
// 必须是 computed：t() 在渲染期求值才能随语言切换即时更新，
// 普通数组会在组件挂载时冻结当前语言（EN 环境显示中文 tab 的根因）
const filterOptions = computed(() => [
  { value: 'all' as const, label: t('tab_all') },
  { value: 'text' as const, label: t('tab_text') },
  { value: 'images' as const, label: t('tab_images') },
  { value: 'links' as const, label: t('tab_links') },
  { value: 'files' as const, label: t('tab_files') },
])

const activeFilter = computed(() => clip.activeFilter.value)
const selectedCount = computed(() => clip.selectedCount.value)
const searchInput = ref(clip.searchQuery.value)

// 与全局 searchQuery 双向同步（外部清空时输入框也要清空）
watch(
  () => clip.searchQuery.value,
  (q) => {
    if (q !== searchInput.value) searchInput.value = q
  },
)

function onSearchFocus() {
  showHistory.value = true
  sh.load()
}

function onSearchBlur() {
  // 延迟关闭，确保下拉项 mousedown 能先触发
  setTimeout(() => {
    showHistory.value = false
  }, 150)
}

// 输入防抖 300ms，避免每敲一个字母都打后端；用 id 标记避免与立即提交/清空竞态。
let searchSessionId = 0
const debouncedSetSearch = useDebounceFn((id: number, q: string) => {
  if (id !== searchSessionId) return
  clip.setSearch(q)
}, 300)

watch(searchInput, (q) => {
  searchSessionId++
  debouncedSetSearch(searchSessionId, q)
})

async function commitSearch(kw?: string) {
  searchSessionId++ // 废弃可能正在 pending 的防抖调用
  const keyword = (kw ?? searchInput.value).trim()
  if (!keyword) return
  searchInput.value = keyword
  clip.setSearch(keyword)
  await sh.record(keyword) // 失败已在 composable 内 console.warn
}

function pickHistory(kw: string) {
  searchInput.value = kw
  commitSearch(kw)
}

function clearSearch() {
  searchSessionId++ // 废弃可能正在 pending 的防抖调用
  searchInput.value = ''
  clip.clearSearch()
}
</script>

<template>
  <div class="filter-row">
    <div class="segment-control">
      <button
        v-for="opt in filterOptions"
        :key="opt.value"
        class="segment-btn"
        :class="{ active: activeFilter === opt.value }"
        @click="clip.setFilter(opt.value)"
      >
        {{ opt.label }}
      </button>
    </div>
    <div class="tab-spacer" />
    <div class="search-field">
      <Search :size="14" class="search-field-icon" />
      <Input
        v-model="searchInput"
        type="text"
        :placeholder="t('search_ph')"
        class="search-input"
        :class="{ 'has-clear': searchInput.length > 0 }"
        :aria-label="t('search_ph')"
        @focus="onSearchFocus"
        @blur="onSearchBlur"
        @keyup.enter="commitSearch()"
      />
      <button
        v-if="searchInput.length > 0"
        type="button"
        class="search-clear-btn"
        :title="t('clear_search')"
        @click="clearSearch"
      >
        <X :size="14" />
      </button>
      <SearchHistoryDropdown
        v-if="showHistory"
        :keywords="sh.history.value"
        :loaded="sh.loaded.value"
        @pick="pickHistory"
        @clear="sh.clear"
      />
    </div>
    <Button
      variant="ghost"
      size="icon-sm"
      :class="{ 'text-strong': showFilterPanel }"
      :title="t('adv_filter')"
      @click="emit('toggle-filter-panel')"
    >
      <Filter :size="16" />
    </Button>
    <Button
      v-if="selectedCount > 0 && !isArchive"
      variant="outline"
      size="sm"
      class="batch-fav-btn"
      :title="t('batch_favorite_btn')"
      @click="emit('batch-favorite')"
    >
      <Star :size="14" />
      <span>{{ t('batch_favorite_btn') || '收藏' }}</span>
      <span class="batch-count">{{ selectedCount }}</span>
    </Button>
    <Button
      v-if="selectedCount > 0 && !isArchive"
      variant="outline"
      size="sm"
      class="batch-suggest-btn"
      :title="t('ai_suggest_btn_batch')"
      @click="emit('batch-ai-suggest')"
    >
      <Sparkles :size="14" />
      <span>{{ t('ai_suggest_btn_batch') || 'AI 建议' }}</span>
      <span class="batch-count">{{ selectedCount }}</span>
    </Button>
    <Button
      v-if="selectedCount > 0 && !isArchive"
      variant="outline"
      size="sm"
      class="batch-del-btn"
      :title="t('batch_delete_selected_btn')"
      @click="emit('batch-delete')"
    >
      <Trash2 :size="14" />
      <span>{{ t('batch_delete_short') || '删除' }}</span>
      <span class="batch-count">{{ selectedCount }}</span>
    </Button>
    <Button
      v-if="selectedCount > 0 && isArchive"
      variant="outline"
      size="sm"
      class="batch-restore-btn"
      :title="t('unarchive_selected_btn')"
      @click="emit('batch-unarchive')"
    >
      <ArchiveRestore :size="14" />
      <span>{{ t('unarchive_selected_btn') || '恢复' }}</span>
      <span class="batch-count">{{ selectedCount }}</span>
    </Button>
    <Button
      v-if="selectedCount > 0 && isArchive"
      variant="ghost"
      size="icon-sm"
      class="batch-del-btn"
      :title="t('batch_delete_selected_btn')"
      @click="emit('batch-delete')"
    >
      <Trash2 :size="14" />
    </Button>
  </div>
</template>

<style scoped>
.filter-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 24px;
  flex-shrink: 0;
}

/* Pill / segmented control container */
.segment-control {
  display: inline-flex;
  background: var(--bg-hover);
  padding: 3px;
  border-radius: var(--radius-md);
  gap: 2px;
}
.segment-btn {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  padding: 4px 16px;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
  line-height: 1.4;
}
.segment-btn:hover {
  color: var(--text-primary);
  background: var(--bg-active);
}
.segment-btn:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
.segment-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
  font-weight: 600;
}

.tab-spacer {
  flex: 1;
}

/* Search field (always visible) */
.search-field {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.search-field-icon {
  position: absolute;
  left: 10px;
  color: var(--text-tertiary);
  pointer-events: none;
}
.search-input {
  width: 200px;
  height: 34px;
  padding: 0 12px 0 32px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  font-size: 13px;
  background: var(--bg-surface);
  color: var(--text-primary);
  outline: none;
  transition: border-color 0.15s;
}
.search-input.has-clear {
  padding-right: 28px;
}
.search-input:focus {
  border-color: var(--border-focus);
  box-shadow: 0 0 0 3px var(--accent-light);
}

.search-clear-btn {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: all 0.15s;
}
.search-clear-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* Batch delete button */
.batch-suggest-btn,
.batch-del-btn,
.batch-restore-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  height: 32px;
  font-size: 12.5px;
  font-weight: 500;
}
.batch-suggest-btn:hover {
  background: var(--accent-bg);
  color: var(--accent);
  border-color: var(--accent);
}
.batch-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  font-size: 11px;
  font-weight: 600;
  border-radius: 999px;
  background: var(--bg-active);
  color: var(--text-primary);
  margin-left: 2px;
}
.batch-suggest-btn .batch-count {
  background: var(--accent);
  color: var(--accent-foreground);
}
.batch-del-btn {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 35%, var(--border-default));
}
.batch-del-btn:hover {
  background: var(--danger-bg);
  color: var(--danger);
  border-color: var(--danger);
}
.batch-del-btn .batch-count {
  background: var(--danger);
  color: var(--danger-foreground);
}
.batch-restore-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-default);
}
</style>
