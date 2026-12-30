<script setup lang="ts">
import FxPageHeader from '@/components/fx/FxPageHeader.vue'
import { ref, computed, onMounted, onActivated, onUnmounted, nextTick, type Component } from 'vue'
import { useI18n } from '@/composables/useI18n'
// 页内小功能提示词按界面语言取（zh/en 双份一处维护 + 末尾语言要求）
import { inlinePromptFor } from '@/utils/inlinePrompts'
import { useMenuAccess } from '@/composables/useMenuAccess'
import {
  ArrowLeft,
  Settings2,
  Palette,
  Keyboard,
  Variable,
  Sparkles,
  Workflow,
  CreditCard,
  Database,
  ShieldCheck,
  Info,
  Search,
  X,
} from 'lucide-vue-next'
import GeneralSettings from './settings-dialog/GeneralSettings.vue'
import { useConfigStore } from '@/stores/configStore'
import AppearanceSettings from './settings-dialog/AppearanceSettings.vue'
import PrivacySettings from './settings-dialog/PrivacySettings.vue'
import DataSettings from './settings-dialog/DataSettings.vue'
import SubscriptionSettings from './settings-dialog/SubscriptionSettings.vue'
import TemplateVarsSettings from './settings-dialog/TemplateVarsSettings.vue'
import AboutView from './settings-dialog/AboutView.vue'
import AIProviderSettings from './settings-dialog/AIProviderSettings.vue'
import WorkflowRuleSettings from './settings-dialog/WorkflowRuleSettings.vue'
import ShortcutsSettings from './settings-dialog/ShortcutsSettings.vue'
import ThemeSubPage from './settings-dialog/sub-pages/ThemeSubPage.vue'
import ShortcutsSubPage from './settings-dialog/sub-pages/ShortcutsSubPage.vue'
import SecuritySubPage from './settings-dialog/sub-pages/SecuritySubPage.vue'
import SessionsSubPage from './settings-dialog/sub-pages/SessionsSubPage.vue'
import NotificationsSubPage from './settings-dialog/sub-pages/NotificationsSubPage.vue'
import ExportSubPage from './settings-dialog/sub-pages/ExportSubPage.vue'
import FeedbackSubPage from './settings-dialog/sub-pages/FeedbackSubPage.vue'
import PricingSubPage from './settings-dialog/sub-pages/PricingSubPage.vue'
import BillingSubPage from './settings-dialog/sub-pages/BillingSubPage.vue'
import InlineAiCard from '@/components/ai/InlineAiCard.vue'
import { useInlineAi } from '@/composables/useInlineAi'
import { useSettingsSearch, type SearchRow } from './useSettingsSearch'
import FxSelectionRing from '@/components/fx/FxSelectionRing.vue'
import {
  SUB_PAGE_REGISTRY,
  SUB_PAGE_HOME_SECTION,
  parsePendingSettingsSection,
  resolveInitialSection,
  type PendingSettingsTarget,
} from './settingsSection'

const { t, tf, currentLang } = useI18n()
const { can } = useMenuAccess()
const configStore = useConfigStore()

const props = defineProps<{ aiEnabled?: boolean }>()
// open-modal：设置内「当前套餐」子页（PricingSubPage）点开升级弹窗流时上抛，HomeView 绑定
const emit = defineEmits<{ 'open-modal': [type: string] }>()

// A5「审查设置」内联结果卡：设置快照交给 AI 逐项给风险与建议（结构化 JSON，可跳转分节），不跳侧栏
const reviewAi = useInlineAi()
const showReview = ref(false)
interface ReviewItem {
  key: string
  level: 'ok' | 'warn' | 'risk'
  advice: string
}
const reviewItems = ref<ReviewItem[] | null>(null)

// 快照行携带分节 key，供 AI 输出回填与「前往设置」跳转
const REVIEW_SNAPSHOT = computed<{ key: string; label: string; value: () => string }[]>(() => [
  {
    key: 'general',
    label: tf('review_label_auto_sync', '自动同步'),
    value: () => (configStore.autoSync ? tf('review_value_on', '开') : tf('review_value_off', '关')),
  },
  {
    key: 'general',
    label: tf('review_label_sync_interval', '同步间隔'),
    value: () =>
      configStore.syncInterval === 0
        ? tf('review_value_realtime', '实时')
        : tf('review_value_minutes', '{n} 分钟', { n: configStore.syncInterval }),
  },
  {
    key: 'data',
    label: tf('review_label_max_history', '历史上限'),
    value: () =>
      configStore.maxHistory >= 999999
        ? tf('review_value_unlimited', '不限')
        : tf('review_value_items', '{n} 条', { n: configStore.maxHistory }),
  },
  {
    key: 'general',
    label: tf('review_label_image_compress', '图片压缩'),
    value: () => (configStore.imageCompress ? tf('review_value_on', '开') : tf('review_value_off', '关')),
  },
  {
    key: 'privacy',
    label: tf('review_label_privacy_mode', '隐私模式'),
    value: () => (configStore.privacyMode ? tf('review_value_on', '开') : tf('review_value_off', '关')),
  },
  {
    key: 'privacy',
    label: tf('review_label_auto_blur', '失焦自动隐藏敏感内容'),
    value: () => (configStore.autoBlur ? tf('review_value_on', '开') : tf('review_value_off', '关')),
  },
  {
    key: 'general',
    label: tf('review_label_language', '界面语言'),
    value: () => (currentLang.value === 'zh' ? '中文' : 'English'),
  },
])

function buildReviewContext(): string {
  return REVIEW_SNAPSHOT.value.map((r) => `- [${r.key}] ${r.label}: ${r.value()}`).join('\n')
}

/** 容错解析 AI 输出：剥 ```json 围栏 → 取首尾大括号；失败返回 null（降级纯文本） */
function parseReview(raw: string): ReviewItem[] | null {
  try {
    let s = String(raw || '').trim()
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/)
    if (fence) s = fence[1].trim()
    const start = s.indexOf('{')
    const end = s.lastIndexOf('}')
    if (start === -1 || end === -1 || end <= start) return null
    const obj = JSON.parse(s.slice(start, end + 1))
    if (!obj || !Array.isArray(obj.items)) return null
    const out: ReviewItem[] = []
    for (const it of obj.items) {
      if (!it || typeof it.key !== 'string' || typeof it.advice !== 'string') continue
      const level = it.level === 'warn' || it.level === 'risk' ? it.level : 'ok'
      out.push({ key: it.key, level, advice: it.advice })
    }
    return out.length ? out : null
  } catch {
    return null
  }
}

function runReview() {
  showReview.value = true
  reviewItems.value = null
  // prompt 按当前界面语言取（zh/en 双份见 utils/inlinePrompts.ts），末尾附语言要求
  reviewAi.run(inlinePromptFor('review'), buildReviewContext(), { maxTokens: 4096 }).then(() => {
    if (reviewAi.status.value === 'done') reviewItems.value = parseReview(reviewAi.text.value)
  })
}

function aiReview() {
  // 卡片已展开时再次点击 = 收起
  if (showReview.value) {
    closeReview()
    return
  }
  runReview()
}

function closeReview() {
  showReview.value = false
  reviewItems.value = null
  reviewAi.reset()
}

function gotoSection(key: string) {
  // 只允许跳到已知分节，防止 AI 幻觉 key 打破布局
  if (!sections.value.some((s) => s.key === key)) return
  scrollToSection(key)
}

// v2 原型（settings.html）：设置是「页面」而非弹窗 —— 左侧锚点导航 + 右侧全部分组堆叠滚动。
// 现有 dialog 组件原样迁入作为分组内容; 子页（ themes/security/... ）以页内替换视图呈现（返回即回）。
interface Section {
  key: string
  label: string
  desc: string
  icon: unknown
  gated?: boolean
}
const SECTION_ICONS: Record<string, unknown> = {
  general: Settings2,
  appearance: Palette,
  shortcuts: Keyboard,
  vars: Variable,
  ai: Sparkles,
  workflow: Workflow,
  subscription: CreditCard,
  data: Database,
  privacy: ShieldCheck,
  about: Info,
}
const sections = computed<Section[]>(() => {
  const all: Section[] = [
    { key: 'general', icon: Settings2, label: t('sg_gen'), desc: tf('set_d_general', '启动、语言与服务器连接') },
    { key: 'appearance', icon: Palette, label: t('sg_appear'), desc: tf('set_d_appearance', '主题、字号与界面风格') },
    { key: 'shortcuts', icon: Keyboard, label: t('sg_shortcuts'), desc: tf('set_d_shortcuts', '全局快捷键与录制') },
    {
      key: 'vars',
      icon: Variable,
      label: t('sg_tpl_vars', '模板变量'),
      desc: tf('set_d_vars', '模板变量的默认值管理'),
    },
    { key: 'ai', icon: Sparkles, label: t('sg_ai'), desc: tf('set_d_ai', 'AI 模型与提供商配置'), gated: true },
    {
      key: 'workflow',
      icon: Workflow,
      label: t('sg_workflow', '自动化'),
      desc: tf('set_d_workflow', '剪贴自动化规则'),
    },
    {
      key: 'subscription',
      icon: CreditCard,
      label: t('sg_sub_bill'),
      desc: tf('set_d_sub', '当前套餐与账单'),
      gated: true,
    },
    { key: 'data', icon: Database, label: t('sg_data'), desc: tf('set_d_data', '导出、导入与清理') },
    { key: 'privacy', icon: ShieldCheck, label: t('sg_privacy'), desc: tf('set_d_privacy', '密码、会话与通知偏好') },
    { key: 'about', icon: Info, label: t('sg_about'), desc: tf('set_d_about', '版本与许可') },
  ]
  return all.filter((s) => !s.gated || can(`settings.${s.key}`))
})

const activeSubPage = ref('')
const subPageRegistry = SUB_PAGE_REGISTRY
const subPageLabel = computed(() => {
  const entry = subPageRegistry[activeSubPage.value]
  return entry ? t(entry) : activeSubPage.value
})

const SECTION_COMPONENTS: Record<string, Component> = {
  general: GeneralSettings,
  appearance: AppearanceSettings,
  shortcuts: ShortcutsSettings,
  vars: TemplateVarsSettings,
  ai: AIProviderSettings,
  workflow: WorkflowRuleSettings,
  subscription: SubscriptionSettings,
  data: DataSettings,
  privacy: PrivacySettings,
  about: AboutView,
}

const SUB_PAGE_COMPONENTS: Record<string, Component> = {
  themes: ThemeSubPage,
  shortcuts: ShortcutsSubPage,
  security: SecuritySubPage,
  sessions: SessionsSubPage,
  notifications: NotificationsSubPage,
  export: ExportSubPage,
  feedback: FeedbackSubPage,
  pricing: PricingSubPage,
  billing: BillingSubPage,
}

const rootRef = ref<HTMLElement | null>(null)
const activeSection = ref(resolveInitialSection(window.location.search, window.location.hash))
const currentSectionMeta = computed(
  () => sections.value.find((s) => s.key === activeSection.value) || sections.value[0],
)
const currentPanel = computed(() => {
  const allowed = sections.value.some((s) => s.key === activeSection.value)
  return (allowed && SECTION_COMPONENTS[activeSection.value]) || GeneralSettings
})
const currentSubPageComponent = computed(() => SUB_PAGE_COMPONENTS[activeSubPage.value] || null)

// 从哪个设置分节进入的子页，返回时回到那个分类（不滚动找旧锚点）
const returnSection = ref(activeSection.value)
function openSubPage(page: string) {
  if (!(page in SUB_PAGE_COMPONENTS)) return
  returnSection.value = SUB_PAGE_HOME_SECTION[page] || activeSection.value
  if (SUB_PAGE_HOME_SECTION[page]) activeSection.value = SUB_PAGE_HOME_SECTION[page]
  activeSubPage.value = page
  clearSearch()
}
function goBack() {
  activeSubPage.value = ''
  if (returnSection.value) activeSection.value = returnSection.value
  rootRef.value?.scrollTo({ top: 0 })
}

function scrollToSection(key: string) {
  if (!sections.value.some((s) => s.key === key)) return
  activeSubPage.value = ''
  activeSection.value = key
  rootRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

// 跨分类搜索补充索引：未挂载分类也能被分组名/描述搜到并切过去
const extraSearchRows = (): SearchRow[] =>
  sections.value.flatMap((s) => [
    { label: s.label, hint: '', sectionKey: s.key, sectionLabel: s.label },
    { label: s.desc, hint: '', sectionKey: s.key, sectionLabel: s.label },
  ])

const contentRef = ref<HTMLElement | null>(null)
const searchWrapRef = ref<HTMLElement | null>(null)
const {
  query: searchQuery,
  open: searchOpen,
  hits: searchHits,
  active: searchActive,
  reveal: revealHit,
  acceptFirst: acceptSearch,
  moveActive: moveSearchActive,
  openPanel: openSearchPanel,
  setActive: setSearchActive,
  clearSearch,
} = useSettingsSearch({
  root: contentRef,
  scroller: rootRef,
  wrap: searchWrapRef,
  scrollToSection,
  extraRows: extraSearchRows,
})

function applyPendingTarget(target: PendingSettingsTarget) {
  if (!sections.value.some((s) => s.key === target.section)) return
  activeSection.value = target.section
  activeSubPage.value = target.subPage && target.subPage in SUB_PAGE_COMPONENTS ? target.subPage : ''
  rootRef.value?.scrollTo({ top: 0 })
}

function consumePendingSettingsSection() {
  try {
    const raw = sessionStorage.getItem('clipsync-pending-settings-section')
    if (!raw) return
    sessionStorage.removeItem('clipsync-pending-settings-section')
    const target = parsePendingSettingsSection(raw, sections.value.map((s) => s.key))
    if (target) applyPendingTarget(target)
  } catch {
    /* sessionStorage 不可用时不阻塞设置页 */
  }
}

// 契约 SPEC §9.2：handler 只读并消费 sessionStorage，不重新 dispatch 事件
function onOpenSettingsSection() {
  consumePendingSettingsSection()
}

onMounted(() => {
  consumePendingSettingsSection()
  window.addEventListener('clipsync:open-settings-section', onOpenSettingsSection)
})
onActivated(() => {
  consumePendingSettingsSection()
})
onUnmounted(() => {
  window.removeEventListener('clipsync:open-settings-section', onOpenSettingsSection)
})
</script>

<template>
  <div ref="rootRef" class="settings-page">
    <div class="page">
      <div class="page-head">
        <FxPageHeader
          eyebrow="Preferences"
          :title="activeSubPage ? subPageLabel : t('sg_title', '设置')"
          :subtitle="activeSubPage ? '' : t('page_sub_set', '偏好保存在本机 · 仅在当前设备生效')"
        />
        <div class="page-acts">
          <!-- 顶部全文搜索：扫已渲染的设置行，回车/点击结果 = 滚到所属分组 + 高亮该行 -->
          <div v-if="!activeSubPage" ref="searchWrapRef" class="set-search">
            <Search class="set-search-ico" :size="14" />
            <input
              v-model="searchQuery"
              type="text"
              class="set-search-input"
              role="combobox"
              aria-autocomplete="list"
              aria-controls="set-search-panel"
              :aria-expanded="searchOpen && searchQuery.trim() ? 'true' : 'false'"
              :placeholder="tf('set_search_ph', '搜索设置项')"
              :aria-label="tf('set_search_ph', '搜索设置项')"
              autocomplete="off"
              spellcheck="false"
              @focus="openSearchPanel"
              @keydown.down.prevent="moveSearchActive(1)"
              @keydown.up.prevent="moveSearchActive(-1)"
              @keydown.enter.prevent="acceptSearch"
              @keydown.esc.prevent="clearSearch"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="set-search-clear"
              :aria-label="tf('set_search_clear', '清空搜索')"
              :title="tf('set_search_clear', '清空搜索')"
              @click="clearSearch"
            >
              <X :size="12" />
            </button>
            <ul
              v-show="searchOpen && !!searchQuery.trim()"
              id="set-search-panel"
              class="set-search-panel"
              role="listbox"
              :aria-label="tf('set_search_ph', '搜索设置项')"
            >
              <li v-if="!searchHits.length" class="set-search-empty">{{ tf('set_search_empty', '无匹配设置') }}</li>
              <li
                v-for="(h, i) in searchHits"
                :key="h.sectionKey + '|' + h.label + '|' + i"
                class="set-search-item"
                :class="{ 'is-active': i === searchActive }"
                role="option"
                :aria-selected="i === searchActive"
                @mouseenter="setSearchActive(i)"
                @click="revealHit(h)"
              >
                <span class="ssi-main">
                  <span class="ssi-label">{{ h.label }}</span>
                  <span v-if="h.hint" class="ssi-hint">{{ h.hint }}</span>
                </span>
                <span class="ssi-section">{{ h.sectionLabel }}</span>
              </li>
            </ul>
          </div>
          <button
            v-if="!activeSubPage && props.aiEnabled"
            type="button"
            class="pl-btn"
            :class="{ 'pl-btn--on': showReview }"
            @click="aiReview"
          >
            <Sparkles :size="14" /><span>{{ tf('set_ai_review', '审查设置') }}</span>
          </button>
          <!-- 返回：纯图标即可，无需文案 -->
          <button
            v-if="activeSubPage"
            type="button"
            class="pl-btn set-back-btn"
            :title="t('back')"
            :aria-label="t('back')"
            @click="goBack"
          >
            <ArrowLeft :size="15" />
          </button>
        </div>
      </div>

      <!-- A5 内联结果卡：审查设置（结构化建议，warn/risk 可跳转分节；不进侧栏消息流） -->
      <Transition name="settings-panel">
        <InlineAiCard
          v-if="showReview && !activeSubPage"
          class="set-review-card"
          :title="tf('set_ai_review', '审查设置')"
          :status="reviewAi.status.value"
          :text="reviewAi.text.value"
          :error="reviewAi.error.value"
          closable
          @close="closeReview"
          @retry="runReview"
        >
          <template v-if="reviewItems" #body>
            <ul class="review-list">
              <li v-for="(it, i) in reviewItems" :key="i" class="review-item" :class="'lv-' + it.level">
                <span class="review-dot" />
                <span class="review-advice">{{ it.advice }}</span>
                <button
                  v-if="it.level !== 'ok'"
                  type="button"
                  class="pl-btn pl-btn--sm review-goto"
                  @click="gotoSection(it.key)"
                >
                  {{ tf('inline_ai_goto_setting', '前往设置') }}
                </button>
              </li>
            </ul>
          </template>
        </InlineAiCard>
      </Transition>

      <!-- 子页：在当前分类内平滑替换，可返回 -->
      <Transition name="settings-panel" mode="out-in">
        <div v-if="activeSubPage && currentSubPageComponent" key="subpage" class="set-subpage">
          <component
            :is="currentSubPageComponent"
            :key="activeSubPage"
            @back="goBack"
            @open-modal="(type: string) => emit('open-modal', type)"
          />
        </div>

        <!-- 单面板设置：左侧分类单选，右侧只渲染当前分类 -->
        <div v-else class="set-layout" key="panels">
          <nav class="set-nav" :aria-label="t('sg_title', '设置')">
            <FxSelectionRing :active="activeSection" variant="fill" bar :revision="sections.length" />
            <a
              v-for="s in sections"
              :key="s.key"
              :data-ring-key="s.key"
              :class="{ active: activeSection === s.key }"
              role="button"
              tabindex="0"
              :aria-current="activeSection === s.key ? 'true' : undefined"
              @click.prevent="scrollToSection(s.key)"
              @keydown.enter.prevent="scrollToSection(s.key)"
            >
              <component :is="s.icon" :size="13" /><span>{{ s.label }}</span>
            </a>
          </nav>

          <div ref="contentRef" class="set-content">
            <Transition name="settings-panel" mode="out-in">
              <section
                v-if="currentSectionMeta"
                :id="'sec-' + currentSectionMeta.key"
                :key="currentSectionMeta.key"
                class="set-group"
              >
                <h3 class="gt">{{ currentSectionMeta.label }}</h3>
                <p class="gd">{{ currentSectionMeta.desc }}</p>
                <KeepAlive>
                  <component
                    :is="currentPanel"
                    @open-sub-page="openSubPage"
                    @open-modal="(type: string) => emit('open-modal', type)"
                  />
                </KeepAlive>
              </section>
            </Transition>
          </div>
        </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  height: 100%;
  overflow-y: auto;
}
.settings-panel-enter-active,
.settings-panel-leave-active {
  transition:
    opacity var(--ease-d, 180ms) var(--ease),
    transform var(--ease-d, 180ms) var(--ease);
}
.settings-panel-enter-from,
.settings-panel-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
@media (prefers-reduced-motion: reduce) {
  .settings-panel-enter-active,
  .settings-panel-leave-active {
    transition: none;
  }
  .settings-panel-enter-from,
  .settings-panel-leave-to {
    transform: none;
  }
}
/* A5 审查设置：按钮激活态 + 结果卡与结构化建议清单 */
.pl-btn--on {
  background: var(--accent-light);
  border-color: var(--accent);
  color: var(--accent);
}
.set-review-card {
  margin-bottom: 16px;
}
.review-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.review-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12.5px;
}
.review-item:last-child {
  border-bottom: none;
}
.review-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--success);
}
.lv-warn .review-dot {
  background: var(--warning);
}
.lv-risk .review-dot {
  background: var(--danger);
}
.review-advice {
  flex: 1;
  min-width: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.review-goto {
  flex: none;
}
/* 子页返回按钮：方形图标钮，明显但不抢眼 */
.set-back-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  justify-content: center;
  color: var(--text-secondary);
}
.set-back-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.set-content {
  min-width: 0;
}
/* ---- 顶部全文搜索 ---- */
/* 输入框与 .pl-btn 同一套语言：细边框 + 小圆角 + 聚焦走 accent */
.set-search {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 220px;
  height: 30px;
  padding: 0 6px 0 9px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-card);
  color: var(--text-tertiary);
  transition:
    border-color var(--ease-d, 160ms) var(--ease),
    box-shadow var(--ease-d, 160ms) var(--ease);
}
.set-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-light);
}
.set-search-ico {
  flex: none;
}
.set-search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
}
.set-search-input::placeholder {
  color: var(--text-tertiary);
  font-weight: 400;
}
.set-search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
}
.set-search-clear:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.set-search-panel {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: var(--z-popover);
  display: flex;
  flex-direction: column;
  gap: 1px;
  width: min(420px, 80vw);
  max-height: 320px;
  overflow-y: auto;
  margin: 0;
  padding: 4px;
  list-style: none;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-dropdown);
}
.set-search-empty {
  padding: 10px;
  font-size: 12.5px;
  color: var(--text-tertiary);
  text-align: center;
}
.set-search-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.set-search-item.is-active {
  background: var(--accent-light);
}
.ssi-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ssi-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssi-hint {
  font-size: 11.5px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssi-section {
  flex: none;
  max-width: 40%;
  font-size: 11px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 搜索结果命中行的临时高亮：节点由子组件渲染，需要 :deep() 穿透 */
.set-content :deep(.set-search-hit) {
  border-radius: var(--radius-sm);
  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: 2px;
  background: var(--accent-light);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 10%, transparent);
  transition:
    outline-color 180ms var(--ease),
    background-color 180ms var(--ease),
    box-shadow 180ms var(--ease);
}
.set-content :deep(h3.gt.set-search-hit) {
  outline-offset: 0;
}
/* 迁入的 dialog 分组组件自带 sg-* 行样式；在页面里收紧外框，交给 set-group 头部表达层级 */
.set-content :deep(.settings-group) {
  padding: 0;
  background: transparent;
  border: none;
  box-shadow: none;
}
.set-content :deep(.settings-group > .sg-header) {
  display: none;
}
/* 原型：每个分节一张连续大卡片，行与行之间用细分隔线（不再逐行独立卡片）。
   不设 overflow:hidden——卡片末行是 CustomSelect 时下拉弹层会被卡片边缘截断；
   行背景均为透明，圆角处不会穿帮。 */
.set-content :deep(.settings-group) {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
  padding: 4px 14px;
}
.set-content :deep(.settings-group > .sg-row) {
  /* 卡片的 14px 内距 + 行的 12px 负外边距/正内边距互相抵消：文字仍与卡片标题对齐，
     但 hover/选中底色向两侧各撑开 12px——否则底色和文字贴死（用户三轮打回的那条）。 */
  margin: 0 -12px;
  padding: 12px;
  border-radius: var(--radius-sm);
  border-bottom: 1px solid var(--border-subtle);
}
.set-content :deep(.settings-group > .sg-row:last-child) {
  border-bottom: none;
}
.set-content :deep(.settings-group > .sg-row--clickable) {
  cursor: pointer;
}
/* 下拉弹层要盖过下一张设置卡片 */
.set-content :deep(.custom-select-dropdown) {
  z-index: 40;
}
/* 设置项文字统一主色黑（不随主题强调色走） */
.set-content :deep(.settings-group .sg-name) {
  color: var(--text-primary);
  font-weight: 600;
}
.set-content :deep(.settings-group .sg-hint) {
  color: var(--text-secondary);
}
.set-group > .gt {
  color: var(--text-primary);
  font-weight: 700;
}
.set-group > .gd {
  color: var(--text-secondary);
}
</style>
