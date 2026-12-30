<script setup lang="ts">
import { ref, watch, nextTick, computed, onMounted, onUnmounted } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useClipItemDisplay } from '@/composables/useClipItemDisplay'
import FxSpringCheck from '@/components/fx/FxSpringCheck.vue'
import { useReducedMotion } from '@/components/fx/useReducedMotion'
import type { ClipItem } from '@/composables/useClipboard'
import { isCopiedFlashing, isRowEntering } from '@/composables/clipboardState'
import { useClipboardStack } from '@/composables/useClipboardStack'
import Button from '@/components/ui/button/Button.vue'
import FavoriteStarCell from '@/components/clipboard/FavoriteStarCell.vue'
import CodePreviewBlock from '@/components/clipboard/rich/CodePreviewBlock.vue'
import ColorSwatch from '@/components/clipboard/rich/ColorSwatch.vue'
import LinkRichCard from '@/components/clipboard/rich/LinkRichCard.vue'
import { buildOcrSegments, resolveContentKind } from '@/components/clipboard/rich/contentKind'
import {
  Copy,
  Check,
  Image as ImageIcon,
  Link,
  FileText,
  Folder,
  Archive,
  ArchiveRestore,
  Trash2,
  Lock,
  Clock,
  MoreHorizontal,
  History,
  Type,
  Link2,
  Code2,
  Sparkles,
  Pin,
  Palette,
  Layers,
  ClipboardType,
  Send,
} from 'lucide-vue-next'

const props = withDefaults(
  defineProps<{
    item: ClipItem
    focused: boolean
    isArchive: boolean
    moreOpenId: string | null
    selecting: boolean
    searchQuery?: string
  }>(),
  { searchQuery: '' },
)

const emit = defineEmits<{
  focus: []
  click: [item: ClipItem]
  dblclick: [item: ClipItem]
  contextmenu: [item: ClipItem, e: MouseEvent]
  preview: [item: ClipItem]
  copy: [item: ClipItem]
  'copy-text': [text: string]
  delete: [item: ClipItem]
  unarchive: [item: ClipItem]
  'toggle-more': [item: ClipItem]
  share: [item: ClipItem]
  reveal: [item: ClipItem]
  'version-history': [item: ClipItem]
  'send-to-device': [item: ClipItem]
  'open-protection': [item: ClipItem]
  'archive-toggle': [item: ClipItem]
  'expiry-from-dropdown': [item: ClipItem, e: MouseEvent]
  'toggle-select': [item: ClipItem, selected: boolean]
  ai: [item: ClipItem]
  'pin-toggle': [item: ClipItem]
}>()

const { t, tf, currentLang } = useI18n()
const display = useClipItemDisplay()
const reducedMotion = useReducedMotion()
const stack = useClipboardStack()

const LOCAL_ID_PREFIX_RE = /^(local-|text-|img-|file-|browser-)/
const isServerItem = computed(() => !LOCAL_ID_PREFIX_RE.test(props.item.id))
const isLocalOnlyFile = computed(() => props.item.type === 'file' && props.item.metadata?.localOnly === true)

// === 单击行为模式：'detail'（默认） | 'copy'，监听设置页实时事件 ===
type RowClickMode = 'detail' | 'copy'
const CLICK_MODE_KEY = 'clipsync-row-click-mode'
function readClickMode(): RowClickMode {
  try {
    return localStorage.getItem(CLICK_MODE_KEY) === 'copy' ? 'copy' : 'detail'
  } catch {
    return 'detail'
  }
}
const rowClickMode = ref<RowClickMode>(readClickMode())
function onRowClickModeEvent(e: Event) {
  const detail = (e as CustomEvent).detail
  if (detail === 'copy' || detail === 'detail') rowClickMode.value = detail
  else rowClickMode.value = readClickMode()
}
onMounted(() => {
  window.addEventListener('clipsync:row-click-mode', onRowClickModeEvent)
  window.addEventListener('storage', onStorageClickMode)
})
function onStorageClickMode(e: StorageEvent) {
  if (e.key === CLICK_MODE_KEY || e.key === null) rowClickMode.value = readClickMode()
}
onUnmounted(() => {
  window.removeEventListener('clipsync:row-click-mode', onRowClickModeEvent)
  window.removeEventListener('storage', onStorageClickMode)
})

let clickTimer: ReturnType<typeof setTimeout> | null = null
function clearClickTimer() {
  if (clickTimer) {
    clearTimeout(clickTimer)
    clickTimer = null
  }
}
function triggerRowPrimary() {
  if (props.item.type === 'file') emit('preview', props.item)
  else emit('click', props.item)
}
function onRowClick() {
  if (props.selecting) {
    emit('toggle-select', props.item, !props.item.selected)
    return
  }
  // 未解锁受保护条目：点击直接走解锁流程
  if (!display.isItemVisible(props.item)) {
    emit('open-protection', props.item)
    return
  }
  if (rowClickMode.value === 'copy') {
    // 220ms click timer 区分单击复制与双击（双击仍走原 dblclick 契约，不触发两次复制）
    clearClickTimer()
    clickTimer = setTimeout(() => {
      clickTimer = null
      emit('copy', props.item)
    }, 220)
    return
  }
  triggerRowPrimary()
}
function onRowDblClick() {
  clearClickTimer()
  emit('dblclick', props.item)
}
onUnmounted(clearClickTimer)

// 一键复制：本地 1.2s Check 反馈 + 全局 isCopiedFlashing 双保险
const localCopied = ref(false)
let localCopiedTimer: ReturnType<typeof setTimeout> | null = null
const showCopied = computed(() => localCopied.value || isCopiedFlashing(props.item.id))
function onCopyClick() {
  emit('copy', props.item)
  localCopied.value = true
  if (localCopiedTimer) clearTimeout(localCopiedTimer)
  localCopiedTimer = setTimeout(() => {
    localCopied.value = false
    localCopiedTimer = null
  }, 1200)
}
onUnmounted(() => {
  if (localCopiedTimer) clearTimeout(localCopiedTimer)
})

function onCopyRichText(text: string) {
  emit('copy-text', text)
}

// === contentKind 派生与 OCR 摘要（兼容 T3 并行字段） ===
const itemExt = computed(() => props.item as ClipItem & { ocrText?: string; contentKind?: string })
const plainText = computed(() => display.displayContent(props.item))
const kind = computed(() => resolveContentKind({ type: props.item.type, content: plainText.value, contentKind: itemExt.value.contentKind }))
const isLink = computed(() => kind.value === 'link')
const isCode = computed(() => kind.value === 'code')
const isColor = computed(() => kind.value === 'color')
const tileClass = computed(() => {
  if (props.item.type === 'image') return 't-image'
  if (props.item.type === 'file') return 't-file'
  if (isLink.value) return 't-link'
  if (isCode.value || isColor.value) return 't-code'
  return 't-text'
})
const badgeClass = computed(() => tileClass.value.replace('t-', 'b-'))
const badgeLabel = computed(() =>
  isColor.value ? 'CLR' : isCode.value ? 'CODE' : display.getTypeLabel(props.item.type),
)

const ocrText = computed(() => (display.isItemVisible(props.item) ? String(itemExt.value.ocrText || '').trim() : ''))
const ocrParts = computed(() => buildOcrSegments(ocrText.value, props.searchQuery))

const expiresWithin24h = computed(() => {
  if (!props.item.expiresAt) return false
  const diff = new Date(props.item.expiresAt).getTime() - Date.now()
  return diff > 0 && diff <= 24 * 3600 * 1000
})

function addToStack() {
  const ok = stack.addItem(props.item)
  if (ok) {
    stack.enabled.value = true
    stack.collapsed.value = false
  }
}

// Esc 关闭本行「更多」菜单
function onMoreKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    if (props.moreOpenId === props.item.id) emit('toggle-more', props.item)
  }
}

// 键盘 ↑↓ 移动焦点行时必须把它滚进可视区
const rowRef = ref<HTMLElement | null>(null)
watch(
  () => props.focused,
  (isFocused) => {
    if (!isFocused) return
    nextTick(() => {
      rowRef.value?.scrollIntoView?.({ block: 'nearest' })
    })
  },
)
</script>

<template>
  <div
    ref="rowRef"
    class="clip-item"
    :class="{
      focused,
      selected: item.selected,
      selecting,
      'row-enter': isRowEntering(item.id),
      'row-copied': isCopiedFlashing(item.id),
    }"
    @mouseenter="emit('focus')"
    @click="onRowClick"
    @dblclick="onRowDblClick"
    @contextmenu.prevent="emit('contextmenu', item, $event)"
    @keydown.esc="onMoreKeydown"
  >
    <!-- 到达高光独立裁切层：不污染 .clip-item 的 overflow，菜单绝不被裁 -->
    <div v-if="isRowEntering(item.id) && !reducedMotion" class="clip-sheen-layer" aria-hidden="true">
      <div class="clip-sheen-beam" />
    </div>

    <!-- 原型：复选框仅批量选择模式渲染且恒显 -->
    <FxSpringCheck
      v-if="selecting"
      class="fx-row-check"
      :checked="item.selected"
      :aria-label="t('select_item', '选择此条')"
      @click.stop
      @change="(checked: boolean) => emit('toggle-select', item, checked)"
    />

    <!-- 条目级密码保护遮罩：受保护且未解锁/超时时覆盖所有内容 -->
    <template v-if="!display.isItemVisible(item)">
      <div class="type-tile t-file"><Lock :size="16" /></div>
      <div class="clip-body">
        <div class="cell-protected-mask">
          <span>{{ t('item_protected_mask') }}</span>
          <Button
            variant="outline"
            size="sm"
            class="h-7 px-3 text-[11px] rounded-md"
            @click.stop="emit('open-protection', item)"
            >{{ t('item_unlock') }}</Button
          >
        </div>
      </div>
    </template>

    <template v-else>
      <div class="type-tile" :class="tileClass">
        <ImageIcon v-if="item.type === 'image'" :size="16" />
        <FileText v-else-if="item.type === 'file'" :size="16" />
        <Link2 v-else-if="isLink" :size="16" />
        <Code2 v-else-if="isCode" :size="16" />
        <Palette v-else-if="isColor" :size="16" />
        <Type v-else :size="16" />
      </div>

      <div class="clip-body">
        <!-- 图片预览 -->
        <template v-if="item.type === 'image'">
          <div class="clip-thumb">
            <img v-if="item.preview && item.preview !== 'loading'" :src="item.preview" alt="" decoding="async" />
            <span v-else class="thumb-placeholder"><ImageIcon :size="16" /></span>
          </div>
          <div v-if="ocrText" class="ocr-row" @click.stop>
            <span class="ocr-snippet">
              <span class="ocr-label">{{ tf('ocr_in_image', '图内文字：') }}</span>
              <template v-for="(seg, i) in ocrParts.segments" :key="i"
                ><mark v-if="seg.match">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template></template
              >
            </span>
            <button
              type="button"
              class="pl-icon-btn ocr-copy-btn"
              :title="tf('ocr_copy', '复制图中文字')"
              @click.stop="onCopyRichText(ocrText)"
            >
              <ClipboardType :size="12" />
            </button>
          </div>
        </template>
        <!-- 文件类型 -->
        <div v-else-if="item.type === 'file'" class="clip-text" style="white-space: nowrap">
          <span v-if="item.id.startsWith('local-') || item.id.startsWith('file-')" class="syncing-label">
            <span class="syncing-dot" /> {{ display.formatContent(item) }}
          </span>
          <span v-else>{{ display.formatContent(item) }}</span>
          <span v-if="isLocalOnlyFile" class="local-only-badge" :title="t('file_local_only_hint')">
            {{ t('file_local_only') }}
          </span>
        </div>
        <!-- 颜色卡 -->
        <ColorSwatch v-else-if="isColor" :value="plainText" @copy-text="onCopyRichText" />
        <!-- 链接卡 -->
        <LinkRichCard v-else-if="isLink" :url="plainText.trim()" @copy-text="onCopyRichText" />
        <!-- 代码卡：DOMPurify 过滤 highlight.js 结果，.code-content 供隐私面纱统一模糊 -->
        <div v-else-if="isCode" class="code-wrap">
          <CodePreviewBlock :code="plainText" />
        </div>
        <!-- 普通文本 -->
        <div v-else class="clip-text">{{ display.formatContent(item) }}</div>

        <div class="clip-meta">
          <span class="badge" :class="badgeClass">{{ badgeLabel }}</span>
          <span>{{ item.source || 'Desktop' }}</span>
          <span class="mono">{{ display.timeAgo(item.timestamp) }}</span>
          <span
            v-if="item.expiresAt"
            class="cell-expiry"
            :class="{ soon: expiresWithin24h }"
            :title="t('exp_label') + ': ' + new Date(item.expiresAt).toLocaleString()"
          >
            <Clock :size="10" />{{ display.formatExpiryShort(item.expiresAt) }}
          </span>
        </div>
      </div>

      <div class="clip-acts" @click.stop>
        <!-- 回收站视图：常驻复制 + 恢复 + 更多 -->
        <template v-if="isArchive">
          <button
            type="button"
            class="pl-icon-btn row-copy-btn"
            :class="{ 'is-copied': showCopied }"
            :title="t('row_copy_hint')"
            :aria-label="t('row_copy_hint')"
            @click.stop="onCopyClick"
          >
            <Check v-if="showCopied" :size="14" />
            <Copy v-else :size="14" />
          </button>
          <button
            type="button"
            class="pl-icon-btn"
            :title="t('unarchive_action')"
            @click.stop="emit('unarchive', item)"
          >
            <ArchiveRestore :size="14" />
          </button>
          <div class="more-wrap">
            <button
              type="button"
              class="pl-icon-btn"
              :title="t('more_actions')"
              @click.stop="emit('toggle-more', item)"
            >
              <MoreHorizontal :size="14" />
            </button>
            <Transition name="more-pop">
              <div v-if="moreOpenId === item.id" class="more-dropdown" @click.stop @keydown="onMoreKeydown">
                <button type="button" class="more-item" @click="emit('archive-toggle', item)">
                  <Archive :size="14" />{{ t('unarchive_action') }}
                </button>
                <div class="more-sep" />
                <button
                  type="button"
                  class="more-item more-item--accent"
                  @click="emit('expiry-from-dropdown', item, $event)"
                >
                  <Clock :size="14" />{{ t('exp_set') }}…
                </button>
                <div class="more-sep" />
                <button type="button" class="more-item more-item--danger" @click="emit('delete', item)">
                  <Trash2 :size="14" />{{ t('delete') }}
                </button>
              </div>
            </Transition>
          </div>
        </template>

        <!-- 主列表视图：常驻一键复制（在收藏/AI 之前）/ 收藏 / AI / 更多 -->
        <template v-else>
          <button
            type="button"
            class="pl-icon-btn row-copy-btn"
            :class="{ 'is-copied': showCopied }"
            :title="t('row_copy_hint')"
            :aria-label="t('row_copy_hint')"
            @click.stop="onCopyClick"
          >
            <Check v-if="showCopied" :size="14" />
            <Copy v-else :size="14" />
          </button>
          <FavoriteStarCell :item="item" />
          <button
            type="button"
            class="pl-icon-btn"
            :title="t('row_ai_hint', '用 AI 处理这条')"
            @click.stop="emit('ai', item)"
          >
            <Sparkles :size="14" />
          </button>
          <div class="more-wrap">
            <button
              type="button"
              class="pl-icon-btn"
              :title="t('more_actions')"
              @click.stop="emit('toggle-more', item)"
            >
              <MoreHorizontal :size="14" />
            </button>
            <Transition name="more-pop">
              <div v-if="moreOpenId === item.id" class="more-dropdown" @click.stop @keydown="onMoreKeydown">
                <button type="button" class="more-item" @click="emit('copy', item)">
                  <Copy :size="14" />{{ t('copy') }}
                </button>
                <button type="button" class="more-item" @click="addToStack(); emit('toggle-more', item)">
                  <Layers :size="14" />{{ tf('add_to_stack', '加入粘贴队列') }}
                </button>
                <button
                  v-if="isServerItem"
                  type="button"
                  class="more-item"
                  @click="emit('send-to-device', item); emit('toggle-more', item)"
                >
                  <Send :size="14" />{{ tf('send_to_device', currentLang === 'en' ? 'Send to device…' : '发送到设备…') }}
                </button>
                <button type="button" class="more-item" @click="emit('share', item)">
                  <Link :size="14" />{{ t('shared_link') }}
                </button>
                <button
                  v-if="item.type === 'file' && display.hasLocalPath(item)"
                  type="button"
                  class="more-item"
                  @click="emit('reveal', item)"
                >
                  <Folder :size="14" />{{ t('show_in_folder') }}
                </button>
                <button type="button" class="more-item" @click="emit('open-protection', item)">
                  <Lock :size="14" />{{ t('protection_set') }}
                </button>
                <button v-if="isServerItem" type="button" class="more-item" @click="emit('version-history', item)">
                  <History :size="14" />{{ t('modal_versions') }}
                </button>
                <button type="button" class="more-item" @click="emit('archive-toggle', item)">
                  <Archive :size="14" />{{ t('archive_action') }}
                </button>
                <button type="button" class="more-item" @click="emit('pin-toggle', item)">
                  <Pin :size="14" />{{ item.pinned ? t('unpin_item', '取消置顶') : t('pin_item', '置顶') }}
                </button>
                <div class="more-sep" />
                <button type="button" class="more-item more-item--subtle" @click.stop>
                  <span class="menu-kbd-hint">{{ tf('row_menu_shortcuts', 'Enter 复制 · Space 详情 · 双击复制') }}</span>
                </button>
                <div class="more-sep" />
                <button
                  type="button"
                  class="more-item more-item--accent"
                  @click="emit('expiry-from-dropdown', item, $event)"
                >
                  <Clock :size="14" />{{ t('exp_set') }}…
                </button>
                <div class="more-sep" />
                <button type="button" class="more-item more-item--danger" @click="emit('delete', item)">
                  <Trash2 :size="14" />{{ t('delete') }}
                </button>
              </div>
            </Transition>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* FxSpringCheck 作为行内第一个 flex 子项：不参与伸缩 */
.fx-row-check {
  flex: none;
}
.cell-protected-mask {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  border: 1px dashed color-mix(in srgb, var(--accent) 40%, transparent);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  color: var(--text-secondary);
}
.cell-protected-mask :deep(button) {
  padding: 2px 12px !important;
}

.syncing-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
}
.syncing-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning);
  animation: syncPulse 1.2s ease-in-out infinite;
  flex-shrink: 0;
}
@keyframes syncPulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

/* 新条目滑入 + 到达光束（独立裁切层，不修改 .clip-item overflow） */
.clip-item.row-enter {
  animation:
    clip-row-slide 0.24s var(--ease),
    clip-row-flash 1.1s ease-out;
}
.clip-sheen-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: inherit;
  pointer-events: none;
  z-index: 2;
}
.clip-sheen-beam {
  position: absolute;
  top: -20%;
  bottom: -20%;
  left: -30%;
  width: 28%;
  transform: skewX(-22deg) translateX(0);
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--accent) 20%, transparent) 50%,
    transparent 100%
  );
  opacity: 0;
  animation: clip-arrival-sheen 680ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
}
@keyframes clip-arrival-sheen {
  0% {
    transform: skewX(-22deg) translateX(0);
    opacity: 0;
  }
  15% {
    opacity: 1;
  }
  85% {
    opacity: 0.8;
  }
  100% {
    transform: skewX(-22deg) translateX(640%);
    opacity: 0;
  }
}
@keyframes clip-row-slide {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
}
@keyframes clip-row-flash {
  0% {
    box-shadow: inset 0 0 0 999px color-mix(in srgb, var(--accent) 10%, transparent);
  }
  100% {
    box-shadow: inset 0 0 0 999px transparent;
  }
}
.clip-item.row-copied {
  animation: clip-row-copied 0.9s var(--ease);
}
@keyframes clip-row-copied {
  0% {
    box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent);
  }
  100% {
    box-shadow: inset 0 0 0 2px transparent;
  }
}
@media (prefers-reduced-motion: reduce) {
  .clip-item.row-enter,
  .clip-item.row-copied {
    animation: none;
  }
}
:global(html.reduce-motion) .clip-sheen-beam,
:global(html.reduce-motion) .clip-item.row-enter {
  animation: none !important;
}

.local-only-badge {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  padding: 1px 6px;
  margin-left: 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  color: var(--warning);
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
  vertical-align: middle;
}

/* 缩略图固定尺寸防 CLS + 淡入 */
.clip-thumb {
  width: 100%;
  max-width: 280px;
  height: 72px;
  padding: 0;
  margin-top: 0;
  align-items: center;
  position: relative;
  background: var(--bg-hover);
}
.clip-thumb img {
  width: 100%;
  height: 72px;
  object-fit: cover;
  display: block;
  animation: thumb-fade 150ms ease-out;
}
@keyframes thumb-fade {
  from {
    opacity: 0;
  }
}
.thumb-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-tertiary);
  opacity: 0.5;
}

.ocr-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  min-width: 0;
}
.ocr-snippet {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ocr-label {
  color: var(--text-tertiary);
}
.ocr-snippet mark {
  background: color-mix(in srgb, var(--warning) 24%, transparent);
  color: var(--text-primary);
  border-radius: 3px;
  padding: 0 1px;
}
.ocr-copy-btn {
  flex: none;
  width: 24px;
  height: 24px;
}
.code-wrap {
  min-width: 0;
}

/* 行内常驻动作列：覆盖全局 hover-only opacity（保留 hover 全显），一键复制不喧宾夺主 */
.clip-item .clip-acts {
  opacity: 0.92;
  pointer-events: auto;
  transform: translateY(-50%);
}
.clip-item:hover .clip-acts,
.clip-item.focused .clip-acts {
  opacity: 1;
}
.clip-body {
  padding-right: 124px;
}
.clip-item.is-archive-row .clip-body {
  padding-right: 96px;
}
.row-copy-btn {
  color: var(--text-primary);
}
.row-copy-btn:hover,
.row-copy-btn.is-copied {
  color: var(--accent);
  background: var(--accent-light);
}

.cell-expiry {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 5px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  color: var(--warning);
  font-size: 10px;
  white-space: nowrap;
}
.cell-expiry.soon {
  font-weight: 600;
}

.pl-icon-btn.act-danger:hover {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

/* 「更多」操作下拉：origin top-right 150ms 入场 / 120ms 退场 */
.more-wrap {
  position: relative;
  display: inline-flex;
}
.more-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: var(--z-dropdown);
  min-width: 184px;
  padding: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-pop);
}
.more-pop-enter-active {
  transition:
    opacity 150ms var(--ease),
    transform 150ms var(--ease);
}
.more-pop-leave-active {
  transition:
    opacity 120ms ease-in,
    transform 120ms ease-in;
  pointer-events: none;
}
.more-pop-enter-from,
.more-pop-leave-to {
  opacity: 0;
  transform: scale(0.96) translateY(-3px);
}
.more-pop-enter-to,
.more-pop-leave-from {
  transform-origin: top right;
}
.more-pop-enter-active,
.more-pop-leave-active {
  transform-origin: top right;
}
.more-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1;
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms var(--ease);
}
.more-item:hover {
  background: var(--bg-active);
}
.more-item:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
  background: var(--bg-active);
}
.more-item svg {
  flex-shrink: 0;
  color: var(--text-tertiary);
}
.more-item--accent {
  color: var(--accent);
}
.more-item--accent svg {
  color: var(--accent);
}
.more-item--danger {
  color: var(--danger);
}
.more-item--danger svg {
  color: var(--danger);
}
.more-item--subtle {
  cursor: default;
  padding-top: 2px;
  padding-bottom: 2px;
}
.more-item--subtle:hover {
  background: transparent;
}
.menu-kbd-hint {
  font-size: 10.5px;
  color: var(--text-tertiary);
}
.more-sep {
  height: 1px;
  background: var(--border-subtle);
  margin: 4px 2px;
}
</style>
