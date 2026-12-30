<script setup lang="ts">
import { computed, ref, watch, nextTick, onUnmounted } from 'vue'
import { useI18n } from '@/composables/useI18n'
import type { ClipItem } from '@/composables/useClipboard'
import { getCachedContent } from '@/composables/clipboardCache'
import { useImageZoom } from '@/composables/useImageZoom'
import { openUrl } from '@/lib/tauri'
import { api, apiBlob } from '@/api/client'
import { decryptIfE2e } from '@/composables/clipboardLoad'
import { useSonner } from '@/composables/useSonner'
import InlineAiCard from '@/components/ai/InlineAiCard.vue'
import { useInlineAi } from '@/composables/useInlineAi'
// 页内小功能提示词按界面语言取（zh/en 双份一处维护 + 末尾语言要求）
import { inlinePromptFor } from '@/utils/inlinePrompts'
import { fetchFullContentDecrypted } from '@/composables/clipboardLoad'
import { isE2eItem } from '@/utils/e2eCrypto'
import FxSpotlightCard from '@/components/fx/FxSpotlightCard.vue'
import StarBorder from '@/components/fx/StarBorder.vue'
import CodePreviewBlock from '@/components/clipboard/rich/CodePreviewBlock.vue'
import ColorSwatch from '@/components/clipboard/rich/ColorSwatch.vue'
import LinkRichCard from '@/components/clipboard/rich/LinkRichCard.vue'
import { formatJsonText, resolveContentKind } from '@/components/clipboard/rich/contentKind'
import { useClipboard } from '@/composables/useClipboard'
import { ChevronDown, Wand2, ClipboardType } from 'lucide-vue-next'
import {
  Copy,
  Star,
  Trash2,
  X,
  Sparkles,
  Image as ImageIcon,
  Link2,
  Code2,
  FileText,
  Type,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RotateCw,
  Download,
  ExternalLink,
} from 'lucide-vue-next'

const props = defineProps<{ item: ClipItem | null }>()
const emit = defineEmits<{
  close: []
  copy: [item: ClipItem]
  'toggle-fav': [item: ClipItem]
  delete: [item: ClipItem]
  ai: [action: string, item: ClipItem]
}>()

const { t, tf } = useI18n()
const toast = useSonner()

// fx 动效配色：抽屉内容面板聚光 + 底部主操作绕边流光（与工具栏 CTA 同一套 accent 配方）
const PANEL_SPOT = 'color-mix(in srgb, var(--accent) 10%, transparent)'
const FOOT_GLOW = 'color-mix(in srgb, var(--accent) 70%, white)'

const clip = useClipboard()

const TYPE_META: Record<string, { tile: string; badge: string; label: string; icon: any }> = {
  text: { tile: 't-text', badge: 'b-text', label: '文本', icon: Type },
  link: { tile: 't-link', badge: 'b-link', label: '链接', icon: Link2 },
  code: { tile: 't-code', badge: 'b-code', label: '代码', icon: Code2 },
  color: { tile: 't-code', badge: 'b-code', label: '颜色', icon: Code2 },
  image: { tile: 't-image', badge: 'b-image', label: '图片', icon: ImageIcon },
  file: { tile: 't-file', badge: 'b-file', label: '文件', icon: FileText },
}

const kind = computed(() =>
  props.item
    ? resolveContentKind({
        type: props.item.type,
        content: fullContent.value,
        contentKind: (props.item as ClipItem & { contentKind?: string }).contentKind,
      })
    : 'text',
)
const meta = computed(() => {
  if (kind.value === 'color') return TYPE_META.color
  if (kind.value === 'code') return TYPE_META.code
  if (kind.value === 'link') return TYPE_META.link
  return TYPE_META[props.item?.type || 'text'] || TYPE_META.text
})
const isCode = computed(() => kind.value === 'code')
const metaLabel = computed(() => {
  if (kind.value === 'color') return t('type_color', '颜色')
  if (kind.value === 'code') return t('type_code', '代码')
  if (kind.value === 'link') return t('type_link', '链接')
  const type = props.item?.type || 'text'
  if (type === 'image') return t('type_image', '图片')
  if (type === 'file') return t('type_file', '文件')
  return t('type_text', '文本')
})

const formattedJson = ref<string | null>(null)
const ocrExpanded = ref(false)
const ocrFullText = computed(() => String((props.item as (ClipItem & { ocrText?: string }) | null)?.ocrText || '').trim())

function formatJsonNow() {
  const out = formatJsonText(formattedJson.value ?? fullContent.value)
  if (out === null) {
    toast.show(tf('json_invalid', '不是合法的 JSON'), 'error')
    return
  }
  formattedJson.value = out
}

async function copyFormattedJson() {
  const target = formattedJson.value ?? formatJsonText(fullContent.value)
  if (!target) {
    toast.show(tf('json_invalid', '不是合法的 JSON'), 'error')
    return
  }
  const ok = await clip.copyText(target)
  toast.show(ok ? tf('formatted_copied', '已复制格式化结果') : t('copy_failed'), ok ? 'success' : 'error')
}

async function copyPlainText(text: string) {
  const ok = await clip.copyText(text)
  toast.show(ok ? t('copied') : t('copy_failed'), ok ? 'success' : 'error')
}

/* B7：E2E 条目按需解密——打开抽屉时拉全文解密入缓存；失败保持 [E2E] 占位 */
const e2ePlain = ref('')
watch(
  () => props.item?.id,
  async () => {
    e2ePlain.value = ''
    const it = props.item
    if (!it || it.type === 'image' || it.type === 'file') return
    const e2e = isE2eItem(it.metadata)
    // 非 E2E 但列表预览（5000 字截断）小于服务端 contentSize 时，后台静默拉全文替换展示
    const previewLen = (it.content || it.preview || '').length
    const truncated = Number(it.contentSize || 0) > previewLen + 16
    if (!e2e && (!truncated || it.isProtected)) return
    const plain = await fetchFullContentDecrypted(it)
    if (plain !== null && props.item?.id === it.id) e2ePlain.value = plain
  },
  { immediate: true },
)

/* 全文：E2E 解密结果 → 本地缓存全文 → 条目自带内容（E2E 未解出时即 [E2E] 占位） */
const fullContent = computed(() => {
  if (!props.item) return ''
  return e2ePlain.value || getCachedContent(props.item.id) || props.item.content || props.item.preview || ''
})

const sizeText = computed(() => {
  if (!props.item || props.item.type === 'image') return ''
  const n = props.item.contentSize
  if (!n || !Number.isFinite(Number(n))) return ''
  const b = Number(n)
  return b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`
})

function fmtTime(ts: number): string {
  try {
    const d = new Date(ts)
    const p = (n: number) => (n < 10 ? '0' + n : String(n))
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  } catch {
    return ''
  }
}

/**
 * 抽屉三个 AI 动作：prompt 不写死在数组里，只带**变体 key**，调用时才按当前界面语言取文案
 * （见 utils/inlinePrompts.ts）⇒ 切语言后下一个请求立刻生效。
 */
const AI_ACTS = [
  { key: 'summary', i18n: 'ai_act_summary', fallback: '总结', promptKey: 'drawerSummary' },
  // 目标语言固定英文（与界面语言无关）⇒ 请求体带 languageOverride: 'en'，
  // 让服务端跳过按 X-UI-Locale 追加的语言强化要求（否则中文界面下会出现「只允许用简体中文回答」）
  {
    key: 'translate',
    i18n: 'ai_act_translate',
    fallback: '翻译为英文',
    promptKey: 'drawerTranslate',
    languageOverride: 'en',
  },
  { key: 'extract', i18n: 'ai_act_extract', fallback: '提取关键信息', promptKey: 'drawerExtract' },
] as const

// A6 抽屉原位 AI：页内 InlineAiCard 出结果，不跳侧栏；再次点击同一按钮收起，切换条目自动收起
const drawerAi = useInlineAi()
const activeAiAct = ref<string | null>(null)
const activeActMeta = computed(() => AI_ACTS.find((a) => a.key === activeAiAct.value) || null)

function onAiAct(act: (typeof AI_ACTS)[number]) {
  if (activeAiAct.value === act.key) {
    closeDrawerAi()
    return
  }
  const content = fullContent.value.trim()
  if (!content) {
    toast.show(tf('inline_ai_no_text', '该条目没有可分析的文本内容'), 'info')
    return
  }
  activeAiAct.value = act.key
  drawerAi.run(inlinePromptFor(act.promptKey), content.slice(0, 20000), {
    languageOverride: 'languageOverride' in act ? act.languageOverride : undefined,
  })
}

function closeDrawerAi() {
  activeAiAct.value = null
  drawerAi.reset()
}

/** 结果卡的重试：重跑当前动作（不能走 onAiAct，否则同 key 会先收起） */
function retryDrawerAi() {
  const act = activeActMeta.value
  const content = fullContent.value.trim()
  if (!act || !content) return
  // 重试用当前语言重取（用户可能中途切了语言）
  drawerAi.run(inlinePromptFor(act.promptKey), content.slice(0, 20000), {
    languageOverride: 'languageOverride' in act ? act.languageOverride : undefined,
  })
}

watch(
  () => props.item?.id,
  () => {
    if (activeAiAct.value) closeDrawerAi()
    formattedJson.value = null
    ocrExpanded.value = false
  },
)

/* 图片查看：与老版图片弹窗同一套缩放/旋转/拖拽能力（滚轮缩放、按住平移） */
const {
  imgZoom,
  imgPanX,
  imgPanY,
  imgRotate,
  IMG_ZOOM_MIN,
  IMG_ZOOM_MAX,
  resetImgZoom,
  rotateLeft,
  rotateRight,
  zoomIn,
  zoomOut,
  onImgWheel,
  onImgPointerDown,
  onImgPointerMove,
  onImgPointerUp,
  imgCursor,
} = useImageZoom()

// 切换条目时重置图片视图
watch(
  () => props.item?.id,
  () => resetImgZoom(),
)

// 行内 preview 是 128px 缩略图：抽屉先秒显缩略图，后台按需拉高清原图无缝替换。
// 只保留当前条目的高清图，切换/关闭抽屉立即 revoke 旧 Blob URL —— 4K 截图解码后可达数十 MB，
// 之前最多缓存 12 张会把渲染进程内存长期撑大。
let hiResId = ''
let hiResUrl = ''
const detailImgUrl = ref('')
let detailImgSeq = 0

function isClearLocalImage(src: string): boolean {
  return src.startsWith('data:image')
}

function releaseHiRes() {
  if (hiResUrl.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(hiResUrl)
    } catch {
      /* ignore */
    }
  }
  hiResId = ''
  hiResUrl = ''
}

watch(
  () => (props.item?.type === 'image' ? props.item.id : null),
  async (id) => {
    const seq = ++detailImgSeq
    if (!id) {
      releaseHiRes()
      detailImgUrl.value = ''
      return
    }
    detailImgUrl.value = props.item?.preview && props.item.preview !== 'loading' ? props.item.preview : ''
    const item = props.item
    if (!item || item.type !== 'image' || item.id.startsWith('local-')) {
      releaseHiRes()
      return
    }
    if (hiResId !== id) releaseHiRes()
    if (item.content && isClearLocalImage(item.content)) {
      releaseHiRes()
      hiResId = id
      hiResUrl = item.content
      detailImgUrl.value = item.content
      return
    }
    if (hiResId === id && hiResUrl) {
      detailImgUrl.value = hiResUrl
      return
    }
    try {
      let dataUrl = ''
      if (isE2eItem(item.metadata)) {
        const res = await api<{ contentEncrypted?: string; metadata?: unknown }>('GET', `/api/clipboard/${item.id}`)
        if (res.ok && res.data?.contentEncrypted) {
          dataUrl = (await decryptIfE2e(res.data.contentEncrypted, res.data.metadata ?? item.metadata)) || ''
        }
      } else {
        const res = await apiBlob('GET', `/api/media/${item.id}/download`)
        if (res && res.ok) {
          const blob = await res.blob()
          if (seq === detailImgSeq) {
            const objUrl = URL.createObjectURL(blob)
            releaseHiRes()
            hiResId = id
            hiResUrl = objUrl
            detailImgUrl.value = objUrl
            return
          }
        }
      }
      if (dataUrl && dataUrl.startsWith('data:') && seq === detailImgSeq) {
        releaseHiRes()
        hiResId = id
        hiResUrl = dataUrl
        detailImgUrl.value = dataUrl
      }
    } catch {
      /* 拉原图失败时保留已显示的缩略图，不阻断查看 */
    }
  },
  { immediate: true },
)

onUnmounted(() => {
  detailImgSeq++
  releaseHiRes()
})

const hasImg = computed(() => !!detailImgUrl.value && detailImgUrl.value !== 'loading')

async function downloadImage() {
  const src = detailImgUrl.value || props.item?.content || props.item?.preview
  if (!src) return
  if ('showSaveFilePicker' in window) {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: `clipsync-image-${Date.now()}.png`,
        types: [{ description: 'Image', accept: { 'image/png': ['.png'], 'image/jpeg': ['.jpg'] } }],
      })
      const blob = await (await fetch(src)).blob()
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      toast.show(t('img_saved'), 'success')
      return
    } catch (e: any) {
      if (e?.name === 'AbortError') return // 用户取消
    }
  }
  const a = document.createElement('a')
  a.href = src
  a.download = `clipsync-image-${Date.now()}.png`
  a.click()
  toast.show(t('img_saved'), 'success')
}

/* 链接条目：一键跳浏览器 */
const isLinkItem = computed(() => {
  if (!props.item) return false
  if (props.item.type === 'link') return true
  return /^https?:\/\/\S+$/i.test((fullContent.value || '').trim())
})
function openInBrowser() {
  const url = (fullContent.value || '').trim().split(/\s+/)[0]
  if (url) void openUrl(url)
}

// 图片轻量 FLIP：从行内缩略图位置平滑放大到抽屉视口（无 DOM / jsdom 安全跳过）
watch(
  () => (props.item?.type === 'image' ? props.item.id : null),
  async (id) => {
    if (!id) return
    await nextTick()
    try {
      const safeId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '')
      const source = document.querySelector(`[data-clip-id="${safeId}"] .clip-thumb img`)
      const target = document.querySelector('.drawer-img-viewport img') as HTMLElement | null
      if (!source || !target || typeof target.animate !== 'function') return
      const a = source.getBoundingClientRect()
      const b = target.getBoundingClientRect()
      if (!a.width || !a.height || !b.width || !b.height) return
      target.animate(
        [
          {
            transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`,
            opacity: 0.6,
          },
          { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        ],
        { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      )
    } catch {
      /* 降级无动画 */
    }
  },
)
</script>

<template>
  <Teleport to="body">
    <!-- 进场沿用 .drawer 自带的 pl-slide-l（260ms，原型既有）；Transition 主要负责退场。
         :duration 显式兜底：reduce-motion 把 transition 压到 0.01ms 时 transitionend
         仍会触发，但显式时长保证任何情况下元素都不会卡在离场状态 -->
    <Transition name="fx-drawer" :duration="{ enter: 240, leave: 180 }">
      <!-- 原型 drawer：无遮罩，点击其他条目直接切换内容；仅 ❌ / Esc 关闭 -->
      <aside v-if="item" class="drawer" role="dialog" :aria-label="t('clip_drawer_title', '条目详情')">
        <div class="drawer-head">
          <div class="type-tile" :class="meta.tile">
            <component :is="meta.icon" :size="16" />
          </div>
          <div>
            <div class="dt">{{ tf('clip_drawer_title', '条目详情') }}</div>
            <div class="dd">
              {{ t('clip_drawer_from', '来自') }} {{ item.source || 'Desktop' }} · {{ fmtTime(item.timestamp) }}
            </div>
          </div>
          <button
            type="button"
            class="pl-icon-btn"
            style="margin-left: auto"
            :title="t('close')"
            @click="emit('close')"
          >
            <X :size="15" />
          </button>
        </div>

        <!-- :key 强制切换条目时重挂载 → 播放 pl-fade 淡入；顺带重置滚动与图片查看状态 -->
        <div :key="item.id" class="drawer-body">
          <!-- 图片：可缩放/旋转/拖拽查看（能力对齐老版图片弹窗） -->
          <div v-if="item.type === 'image'" class="panel drawer-content-panel drawer-img-panel">
            <div
              v-if="hasImg"
              class="drawer-img-viewport"
              :style="{ cursor: imgCursor() }"
              @wheel.prevent.stop="onImgWheel"
              @pointerdown="onImgPointerDown"
              @pointermove="onImgPointerMove"
              @pointerup="onImgPointerUp"
              @pointercancel="onImgPointerUp"
            >
              <img
                :src="detailImgUrl"
                alt=""
                draggable="false"
                :style="{
                  transform: `translate(${imgPanX}px, ${imgPanY}px) scale(${imgZoom}) rotate(${imgRotate}deg)`,
                  transition: imgZoom > 1 ? 'none' : 'transform 0.15s ease',
                }"
              />
            </div>
            <div v-else class="pl-empty" style="padding: 32px 16px">
              <ImageIcon :size="24" />
              <div class="t">{{ t('loading') }}</div>
            </div>
            <div v-if="hasImg" class="drawer-img-bar">
              <button
                type="button"
                class="pl-icon-btn"
                :disabled="imgZoom <= IMG_ZOOM_MIN"
                :title="tf('img_zoom_out', '缩小')"
                @click="zoomOut"
              >
                <ZoomOut :size="14" />
              </button>
              <span class="drawer-img-zoom-label">{{ Math.round(imgZoom * 100) }}%</span>
              <button
                type="button"
                class="pl-icon-btn"
                :disabled="imgZoom >= IMG_ZOOM_MAX"
                :title="tf('img_zoom_in', '放大')"
                @click="zoomIn"
              >
                <ZoomIn :size="14" />
              </button>
              <button
                v-if="imgZoom !== 1 || imgRotate !== 0"
                type="button"
                class="pl-icon-btn drawer-img-reset"
                :title="tf('img_reset', '重置')"
                @click="resetImgZoom"
              >
                1:1
              </button>
              <span class="drawer-img-sep" />
              <button type="button" class="pl-icon-btn" :title="tf('img_rotate_left', '左旋90度')" @click="rotateLeft">
                <RotateCcw :size="14" />
              </button>
              <button
                type="button"
                class="pl-icon-btn"
                :title="tf('img_rotate_right', '右旋90度')"
                @click="rotateRight"
              >
                <RotateCw :size="14" />
              </button>
              <span class="drawer-img-sep" />
              <button type="button" class="pl-icon-btn" :title="t('img_download')" @click="downloadImage">
                <Download :size="14" />
              </button>
            </div>
          </div>
          <!-- 图片 OCR 全文（可折叠）+ 复制图中文字 -->
          <div v-if="item.type === 'image' && ocrFullText" class="drawer-ocr-panel">
            <button type="button" class="drawer-ocr-head" @click="ocrExpanded = !ocrExpanded">
              <span>{{ tf('ocr_in_image', '图内文字') }}</span>
              <ChevronDown :size="14" class="drawer-ocr-chevron" :class="{ open: ocrExpanded }" />
            </button>
            <div v-if="ocrExpanded" class="ocr-snippet drawer-ocr-full">{{ ocrFullText }}</div>
            <p v-else class="ocr-snippet drawer-ocr-preview">{{ ocrFullText.slice(0, 120) }}</p>
            <button type="button" class="pl-btn pl-btn--sm" @click="copyPlainText(ocrFullText)">
              <ClipboardType :size="13" /> {{ tf('ocr_copy', '复制图中文字') }}
            </button>
          </div>

          <!-- 代码：高亮预览 + 格式化 JSON / 复制格式化结果 -->
          <FxSpotlightCard
            v-else-if="isCode"
            class="panel drawer-content-panel"
            :spotlight-color="PANEL_SPOT"
            :radius="160"
          >
            <div class="drawer-code-toolbar">
              <button type="button" class="pl-btn pl-btn--sm" @click="formatJsonNow">
                <Wand2 :size="12" /> {{ tf('format_json', '格式化 JSON') }}
              </button>
              <button type="button" class="pl-btn pl-btn--sm" @click="copyFormattedJson">
                <Copy :size="12" /> {{ tf('copy_formatted', '复制格式化结果') }}
              </button>
            </div>
            <CodePreviewBlock
              v-if="!formattedJson"
              :code="fullContent"
              :max-chars="12000"
              class="drawer-code-block"
            />
            <div v-else class="drawer-fulltext code code-content drawer-code-pre">{{ formattedJson }}</div>
          </FxSpotlightCard>

          <!-- 颜色卡 -->
          <div v-else-if="kind === 'color'" class="panel drawer-content-panel drawer-color-panel">
            <ColorSwatch :value="fullContent.trim()" @copy-text="copyPlainText" />
          </div>

          <!-- 链接卡：域名/路径 + 浏览器打开 + 二维码 -->
          <div v-else-if="isLinkItem && kind === 'link'" class="panel drawer-content-panel">
            <LinkRichCard :url="fullContent.trim()" @copy-text="copyPlainText" />
          </div>

          <!-- 普通文本 / 文件：--font-sans -->
          <FxSpotlightCard v-else class="panel drawer-content-panel" :spotlight-color="PANEL_SPOT" :radius="160">
            <div class="drawer-fulltext">{{ formattedJson ?? fullContent }}</div>
          </FxSpotlightCard>

          <div class="drawer-badges">
            <span class="badge" :class="meta.badge">{{ metaLabel }}</span>
            <span v-if="sizeText" class="badge b-gray">{{ sizeText }}</span>
            <span v-if="item.isFavorite" class="badge b-ok">{{ t('fav_done', '已收藏') }}</span>
          </div>

          <div class="drawer-ai-label">{{ t('clip_drawer_ai', '原位 AI 操作（结果在本抽屉内展开）') }}</div>
          <div class="drawer-ai-acts">
            <button
              v-for="a in AI_ACTS"
              :key="a.key"
              type="button"
              class="pl-btn pl-btn--sm"
              :class="{ 'pl-btn--on': activeAiAct === a.key }"
              @click="onAiAct(a)"
            >
              <Sparkles :size="12" />{{ tf(a.i18n, a.fallback) }}
            </button>
          </div>
          <!-- A6 内联结果区：随点随出，不进侧栏消息流 -->
          <InlineAiCard
            v-if="activeAiAct && activeActMeta"
            class="drawer-inline-ai"
            :title="tf(activeActMeta.i18n, activeActMeta.fallback)"
            :status="drawerAi.status.value"
            :text="drawerAi.text.value"
            :display-text="drawerAi.displayText.value"
            :streaming="drawerAi.streaming.value"
            :error="drawerAi.error.value"
            closable
            @close="closeDrawerAi"
            @retry="retryDrawerAi"
          />
        </div>

        <div class="drawer-foot">
          <StarBorder
            as="div"
            custom-class="drawer-copy-border"
            :color="FOOT_GLOW"
            speed="5s"
            :thickness="2"
            border-radius="var(--radius-sm)"
          >
            <button type="button" class="pl-btn pl-btn--acc drawer-copy-btn" @click="emit('copy', item)">
              <Copy :size="14" /><span>{{ t('copy') }}</span>
            </button>
          </StarBorder>
          <button type="button" class="pl-btn" :title="t('favorite')" @click="emit('toggle-fav', item)">
            <Star :size="14" :fill="item.isFavorite ? 'currentColor' : 'none'" />
          </button>
          <button type="button" class="pl-btn pl-btn--danger" :title="t('delete')" @click="emit('delete', item)">
            <Trash2 :size="14" />
          </button>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<style scoped>
.drawer {
  animation: drawer-in 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes drawer-in {
  from {
    transform: translateX(24px);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}
.fx-drawer-leave-active {
  transition:
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 180ms ease-in;
}
.fx-drawer-leave-to {
  transform: translateX(24px);
  opacity: 0;
}
.drawer-fulltext {
  font-family: var(--font-sans, inherit);
}
.drawer-fulltext.code {
  font-family: var(--font-mono, monospace);
}
.drawer-code-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.drawer-code-block {
  max-height: 24em;
  -webkit-line-clamp: unset;
  overflow: auto;
  font-size: 12.5px;
}
.drawer-code-pre {
  max-height: 24em;
  overflow: auto;
  margin-top: 0;
}
.drawer-color-panel {
  padding: 14px;
}
.drawer-ocr-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.drawer-ocr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border: 0;
  background: transparent;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 0;
}
.drawer-ocr-chevron {
  transition: transform 180ms var(--ease);
}
.drawer-ocr-chevron.open {
  transform: rotate(180deg);
}
.drawer-ocr-preview {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.drawer-ocr-full {
  font-size: 12.5px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-primary);
  line-height: 1.6;
  max-height: 240px;
  overflow: auto;
}
@media (prefers-reduced-motion: reduce) {
  .drawer {
    animation: none;
  }
}
/* fx/StarBorder 包住抽屉底部「复制」主操作：外层占满剩余宽度，按钮本体撑满 */
.drawer-copy-border {
  flex: 1;
  min-width: 0;
}
.drawer-copy-btn {
  width: 100%;
}
</style>
