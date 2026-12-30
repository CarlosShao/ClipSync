<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useSonner } from '@/composables/useSonner'
import { api } from '@/api/client'
import { decryptIfE2e } from '@/composables/clipboardLoad'
import ModalDialog from '@/components/ui/ModalDialog.vue'
import Button from '@/components/ui/button/Button.vue'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { computeLineDiff, toSplitRows, type DiffResult } from './versionDiff'
import './modal-shared.css'

const props = defineProps<{ showModalType: string; versionItemId?: string }>()
const emit = defineEmits<{ close: [] }>()

const { t, tf } = useI18n()
const toast = useSonner()

const versionItems = ref<any[]>([])
const loadingVersions = ref(false)
const restoringId = ref<string | null>(null)
const latestVersionNum = ref(0)
const confirmRestoreId = ref<string | null>(null)
const confirmOpen = ref(false)

// Diff 视图状态
const viewMode = ref<'list' | 'diff'>('list')
const baseId = ref('')
const targetId = ref('')
const layoutMode = ref<'inline' | 'split'>('inline')
const narrowLayout = ref(true)
const detailCache = new Map<string, string>()
const detailLoading = ref(false)
const diffResult = ref<DiffResult | null>(null)
const diffError = ref('')
let diffTimer: ReturnType<typeof setTimeout> | null = null
let diffSeq = 0
const diffWrapRef = ref<HTMLElement | null>(null)
let resizeObs: ResizeObserver | null = null

const splitRows = computed(() => (diffResult.value ? toSplitRows(diffResult.value.lines) : []))
const effectiveSplit = computed(() => layoutMode.value === 'split' && !narrowLayout.value)
const versionLabel = (id: string) => {
  const v = versionItems.value.find((x) => x.id === id)
  return v ? `v${v.versionNumber}` : ''
}

async function loadVersions(clipboardItemId: string) {
  loadingVersions.value = true
  versionItems.value = []
  try {
    const res = await api('GET', `/api/versions/${clipboardItemId}?limit=50`)
    if (res.ok && Array.isArray(res.data?.versions)) {
      versionItems.value = res.data.versions
      latestVersionNum.value = res.data.versions[0]?.versionNumber || 0
      if (versionItems.value.length >= 2) {
        baseId.value = versionItems.value[1].id
        targetId.value = versionItems.value[0].id
      } else if (versionItems.value.length === 1) {
        baseId.value = ''
        targetId.value = versionItems.value[0].id
      }
    }
  } catch {
    /* ignore */
  }
  loadingVersions.value = false
}

async function fetchVersionText(v: any): Promise<string> {
  if (!v) return ''
  if (detailCache.has(v.id)) return detailCache.get(v.id)!
  const res = await api('GET', `/api/versions/detail/${v.id}`)
  if (!res.ok || !res.data) throw new Error(res.error || 'Failed to load version detail')
  const raw = res.data.contentEncrypted
  let text = ''
  if (typeof raw === 'string' && raw.length > 0) {
    const plain = await decryptIfE2e(raw, res.data.metadata ?? v.metadata)
    if (plain === null) throw new Error('E2E decrypt failed')
    text = plain
  } else {
    text = v.contentPreview || ''
  }
  detailCache.set(v.id, text)
  return text
}

function scheduleComputeDiff() {
  if (diffTimer) clearTimeout(diffTimer)
  diffResult.value = null
  diffError.value = ''
  const a = versionItems.value.find((x) => x.id === baseId.value)
  const b = versionItems.value.find((x) => x.id === targetId.value)
  if (!b) return
  const seq = ++diffSeq
  detailLoading.value = true
  // 放到下一轮任务里执行纯计算，避免阻塞选择器点击响应
  diffTimer = setTimeout(async () => {
    diffTimer = null
    try {
      await nextTick()
      const [baseText, targetText] = await Promise.all([
        a ? fetchVersionText(a) : Promise.resolve(''),
        fetchVersionText(b),
      ])
      if (seq !== diffSeq) return
      diffResult.value = computeLineDiff(baseText, targetText)
    } catch (e: any) {
      if (seq === diffSeq) diffError.value = String(e?.message || e)
    } finally {
      if (seq === diffSeq) detailLoading.value = false
    }
  }, 24)
}

function compareVersionAt(index: number) {
  const current = versionItems.value[index]
  if (!current || versionItems.value.length === 0) return
  baseId.value = current.id
  targetId.value = index === 0 && versionItems.value.length > 1 ? versionItems.value[1].id : versionItems.value[0].id
  switchView('diff')
}

function switchView(mode: 'list' | 'diff') {
  viewMode.value = mode
  if (mode === 'diff') {
    nextTick(() => {
      observeWidth()
      scheduleComputeDiff()
    })
  }
}

watch([baseId, targetId], () => {
  if (viewMode.value === 'diff') scheduleComputeDiff()
})
watch(layoutMode, () => {
  if (viewMode.value === 'diff') nextTick(observeWidth)
})

function observeWidth() {
  resizeObs?.disconnect()
  if (!diffWrapRef.value || typeof ResizeObserver === 'undefined') return
  const el = diffWrapRef.value
  narrowLayout.value = el.clientWidth < 640
  resizeObs = new ResizeObserver((entries) => {
    narrowLayout.value = (entries[0]?.contentRect.width || el.clientWidth) < 640
  })
  resizeObs.observe(el)
}

watch(
  () => props.showModalType,
  (type) => {
    if (type === 'versions' && props.versionItemId) {
      detailCache.clear()
      viewMode.value = 'list'
      loadVersions(props.versionItemId)
    }
  },
  { immediate: true },
)

function askRestore(versionId: string) {
  confirmRestoreId.value = versionId
  confirmOpen.value = true
}

async function confirmRestore() {
  const id = confirmRestoreId.value
  if (!id) return
  await restoreVersion(id)
  confirmRestoreId.value = null
}

async function restoreVersion(versionId: string) {
  restoringId.value = versionId
  try {
    const res = await api('POST', `/api/versions/restore/${versionId}`)
    if (res.ok) {
      toast.show(t('ver_restored'), 'success')
      window.dispatchEvent(new CustomEvent('clipsync:clipboard-refresh'))
      emit('close')
    } else {
      toast.show(res.error || tf('ver_restore_fail', '恢复失败'), 'error')
    }
  } catch (e: any) {
    toast.show(String(e), 'error')
  } finally {
    restoringId.value = null
  }
}

function formatVersionTime(ts: string): string {
  if (!ts) return ''
  const d = new Date(ts)
  const now = Date.now()
  const diff = now - d.getTime()
  if (diff < 60000) return t('just_now')
  if (diff < 3600000) return Math.floor(diff / 60000) + t('m_ago')
  if (diff < 86400000) return Math.floor(diff / 3600000) + t('h_ago')
  return d.toLocaleDateString()
}

onBeforeUnmount(() => {
  if (diffTimer) clearTimeout(diffTimer)
  resizeObs?.disconnect()
})
</script>

<template>
  <ModalDialog
    :open="showModalType === 'versions'"
    :title="t('modal_versions')"
    max-width="min(960px, 92vw)"
    @close="emit('close')"
  >
    <div class="vh-toolbar">
      <div class="vh-tabs">
        <button type="button" class="vh-tab" :class="{ active: viewMode === 'list' }" @click="switchView('list')">
          {{ tf('ver_tab_list', '版本列表') }}
        </button>
        <button
          type="button"
          class="vh-tab"
          :class="{ active: viewMode === 'diff' }"
          :disabled="versionItems.length === 0"
          @click="switchView('diff')"
        >
          {{ tf('ver_tab_diff', '版本对比') }}
        </button>
      </div>
      <div v-if="viewMode === 'diff'" class="vh-layout-toggle">
        <button
          type="button"
          class="vh-chip"
          :class="{ active: layoutMode === 'inline' }"
          @click="layoutMode = 'inline'"
        >
          {{ tf('ver_layout_inline', '行内对比') }}
        </button>
        <button
          type="button"
          class="vh-chip"
          :class="{ active: layoutMode === 'split' }"
          :disabled="narrowLayout"
          @click="layoutMode = 'split'"
        >
          {{ tf('ver_layout_split', '左右双栏') }}
        </button>
      </div>
    </div>

    <div v-if="loadingVersions" class="modal-state">{{ t('ver_loading') }}</div>
    <div v-else-if="versionItems.length === 0" class="modal-state">{{ t('ver_empty') }}</div>

    <div v-else-if="viewMode === 'list'" class="version-list">
      <div v-for="(v, vi) in versionItems" :key="v.id" class="version-item">
        <div class="version-head" style="cursor: pointer" @click="v._expanded = !v._expanded">
          <span class="version-num">v{{ v.versionNumber }}</span>
          <span class="version-time">{{ formatVersionTime(v.createdAt) }}</span>
        </div>
        <div v-if="!v._expanded" class="version-preview">{{ v.contentPreview || tf('ver_empty_content', '(empty)') }}</div>
        <div v-else class="version-full">
          <div class="version-full-label">{{ t('ver_current_content') }}</div>
          <pre class="version-code">{{ v.contentPreview || tf('ver_empty_content', '(empty)') }}</pre>
          <div v-if="vi < versionItems.length - 1" class="version-diff-hint">
            {{ t('ver_diff_hint') }}: v{{ v.versionNumber }} → v{{ versionItems[vi + 1].versionNumber }}
          </div>
        </div>
        <div class="version-foot">
          <span class="version-device">{{ v.sourceDevice?.name || '' }}</span>
          <div class="vh-actions">
            <Button
              v-if="versionItems.length > 1"
              variant="ghost"
              size="sm"
              @click="compareVersionAt(vi)"
            >
              {{ tf('ver_compare_btn', '对比') }}
            </Button>
            <Button
              v-if="v.versionNumber !== latestVersionNum"
              variant="ghost"
              size="sm"
              class="version-restore-btn"
              :disabled="restoringId === v.id"
              @click="askRestore(v.id)"
            >
              {{ restoringId === v.id ? '...' : t('ver_restore') }}
            </Button>
            <span v-else class="version-current">{{ t('ver_current') }}</span>
          </div>
        </div>
      </div>
    </div>

    <div v-else ref="diffWrapRef" class="vh-diff-panel">
      <div class="vh-pickers">
        <label>
          <span>{{ tf('ver_base_label', '基准 A') }}</span>
          <select v-model="baseId" class="vh-select">
            <option value="">{{ tf('ver_empty_option', '（空 / 最初）') }}</option>
            <option v-for="v in versionItems" :key="v.id" :value="v.id">v{{ v.versionNumber }} · {{ formatVersionTime(v.createdAt) }}</option>
          </select>
        </label>
        <span class="vh-arrow">→</span>
        <label>
          <span>{{ tf('ver_target_label', '目标 B') }}</span>
          <select v-model="targetId" class="vh-select">
            <option v-for="v in versionItems" :key="v.id" :value="v.id">v{{ v.versionNumber }} · {{ formatVersionTime(v.createdAt) }}</option>
          </select>
        </label>
        <span v-if="diffResult" class="vh-stat">+{{ diffResult.added }} / -{{ diffResult.removed }}</span>
      </div>
      <p v-if="diffResult?.truncated" class="vh-truncate-hint">{{ tf('ver_truncate_hint', '文本超过 200,000 字符，仅对比前部内容') }}</p>
      <div v-if="detailLoading" class="modal-state">{{ tf('ver_computing', '正在计算差异…') }}</div>
      <div v-else-if="diffError" class="modal-state vh-error">{{ diffError }}</div>
      <div v-else-if="diffResult" class="vh-diff-body" :class="{ 'vh-diff-body--split': effectiveSplit }">
        <template v-if="!effectiveSplit">
          <div v-for="(line, idx) in diffResult.lines" :key="idx" class="vh-line" :class="`vh-line--${line.type}`">
            <span class="vh-sign">{{ line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ' }}</span>
            <span class="vh-line-text">{{ line.text }}</span>
          </div>
        </template>
        <template v-else>
          <div v-for="(row, idx) in splitRows" :key="idx" class="vh-split-row">
            <div class="vh-split-cell" :class="row.left ? `vh-line--${row.left.type}` : 'vh-line--empty'">
              <span class="vh-line-text">{{ row.left?.text ?? '' }}</span>
            </div>
            <div class="vh-split-cell" :class="row.right ? `vh-line--${row.right.type}` : 'vh-line--empty'">
              <span class="vh-line-text">{{ row.right?.text ?? '' }}</span>
            </div>
          </div>
        </template>
      </div>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      :title="tf('ver_confirm_restore_title', '确认恢复版本')"
      :message="
        confirmRestoreId
          ? tf('ver_confirm_restore_msg', '确定将 {v} 恢复为当前内容吗？', {
              v: versionLabel(confirmRestoreId) || tf('ver_selected_version', '所选版本'),
            })
          : ''
      "
      :confirm-text="t('ver_restore')"
      confirm-variant="default"
      @confirm="confirmRestore"
    />
  </ModalDialog>
</template>

<style scoped>
.vh-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.vh-tabs,
.vh-layout-toggle {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: var(--radius-md);
  background: var(--bg-hover);
}
.vh-tab,
.vh-chip {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 4px 12px;
  border-radius: calc(var(--radius-md) - 3px);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}
.vh-tab.active,
.vh-chip.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 500;
}
.vh-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.version-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 56vh;
  overflow-y: auto;
}
.version-item {
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  border: 1px solid var(--border-subtle);
}
.version-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}
.version-num {
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
}
.version-time {
  font-size: 11px;
  color: var(--text-tertiary);
}
.version-preview {
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.5;
  max-height: 3em;
  overflow: hidden;
  text-overflow: ellipsis;
  word-break: break-all;
}
.version-full {
  margin-top: 6px;
}
.version-full-label {
  font-size: 11px;
  color: var(--text-tertiary);
  margin-bottom: 4px;
}
.version-code {
  font-size: 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 8px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 120px;
  overflow-y: auto;
  font-family: var(--font-mono, monospace);
  color: var(--text-secondary);
  margin: 0;
}
.version-diff-hint {
  font-size: 11px;
  color: var(--accent);
  margin-top: 6px;
}
.version-foot,
.vh-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.version-foot {
  justify-content: space-between;
  margin-top: 8px;
}
.version-device {
  font-size: 11px;
  color: var(--text-tertiary);
}
.version-restore-btn {
  font-size: 12px;
  color: var(--accent);
}
.version-current {
  font-size: 11px;
  color: var(--text-tertiary);
  font-weight: 500;
}
.vh-pickers {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.vh-pickers label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-tertiary);
}
.vh-select {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  min-width: 200px;
}
.vh-arrow {
  color: var(--text-tertiary);
  padding-bottom: 8px;
}
.vh-stat {
  margin-left: auto;
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  color: var(--text-secondary);
}
.vh-truncate-hint {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--warning, #b45309);
}
.vh-diff-body {
  max-height: 56vh;
  overflow: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  background: var(--bg-surface);
}
.vh-line {
  display: flex;
  gap: 10px;
  padding: 2px 10px;
  white-space: pre-wrap;
  word-break: break-all;
}
.vh-sign {
  width: 12px;
  flex-shrink: 0;
  user-select: none;
}
.vh-line--added {
  background: color-mix(in srgb, var(--success, #22c55e) 14%, transparent);
  color: var(--text-primary);
}
.vh-line--removed {
  background: color-mix(in srgb, var(--danger, #ef4444) 14%, transparent);
  color: var(--text-secondary);
  text-decoration: line-through;
}
.vh-line--empty {
  background: var(--bg-hover);
}
.vh-split-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
}
.vh-split-cell {
  padding: 2px 10px;
  white-space: pre-wrap;
  word-break: break-all;
  border-right: 1px solid var(--border-subtle);
}
.vh-split-cell.vh-line--removed {
  text-decoration: line-through;
}
.vh-error {
  color: var(--danger);
}
</style>
