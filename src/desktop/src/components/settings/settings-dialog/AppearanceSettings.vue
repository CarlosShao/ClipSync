<template>
  <div class="settings-group">
    <div class="sg-header">{{ t('sg_appear') }}</div>

    <!-- 4 套精修皮肤卡片（内联四色预览） -->
    <div class="sg-block">
      <div class="sg-label sg-block-head">
        <div class="sg-name">{{ t('sg_theme') }}</div>
        <div class="sg-hint">{{ t('sg_theme_h') }}</div>
      </div>
      <div class="ap-theme-grid">
        <button
          v-for="theme in allThemes"
          :key="theme.value"
          type="button"
          class="ap-theme-card"
          :class="{ active: currentStyle === theme.value }"
          @click="setStyle(theme.value)"
        >
          <span class="ap-theme-preview" :style="{ background: swatchFor(theme.value).bg, color: swatchFor(theme.value).text }">
            <span
              class="ap-theme-surface"
              :style="{ background: swatchFor(theme.value).surface, borderColor: swatchFor(theme.value).accent + '33' }"
            >
              <i :style="{ background: swatchFor(theme.value).accent }" />
              <b>{{ theme.label.split(' ')[0] }}</b>
            </span>
          </span>
          <span class="ap-theme-meta">
            <span>{{ theme.label }}</span>
            <Check v-if="currentStyle === theme.value" :size="13" class="ap-check" />
          </span>
        </button>
      </div>
      <button type="button" class="ap-more-link" @click="emit('open-sub-page', 'themes')">
        <span>{{ en ? 'More theme & mode options' : '更多主题与跟随系统选项' }}</span>
        <ChevronRight :size="13" />
      </button>
    </div>

    <!-- 强调色 -->
    <div class="sg-row">
      <div class="sg-label">
        <div class="sg-name">{{ en ? 'Accent color' : '强调色' }}</div>
        <div class="sg-hint">{{ en ? 'Overrides the skin accent for buttons and highlights' : '覆盖皮肤默认强调色，用于按钮与高亮' }}</div>
      </div>
      <div class="ap-accent-list" role="radiogroup" :aria-label="en ? 'Accent color' : '强调色'">
        <button
          v-for="opt in accentOptions"
          :key="opt"
          type="button"
          role="radio"
          :aria-checked="currentAccent === opt"
          class="ap-accent-dot"
          :class="{ active: currentAccent === opt, 'is-default': opt === 'default' }"
          :style="opt === 'default' ? undefined : { background: accentSwatchColor(opt) }"
          :title="accentLabel(opt)"
          @click="setAccent(opt)"
        >
          <Check v-if="currentAccent === opt" :size="11" :style="{ color: opt === 'default' ? 'var(--accent)' : '#fff' }" />
        </button>
      </div>
    </div>

    <div class="sg-row">
      <div class="sg-label">
        <div class="sg-name">{{ t('sg_mode') }}</div>
        <div class="sg-hint">{{ t('sg_mode_h') }}</div>
      </div>
      <div class="mode-seg-shadcn">
        <Button variant="ghost" size="sm" class="mode-seg-btn-shadcn" :class="{ active: currentMode === 'light' }" @click="setMode('light')">
          <Sun :size="14" />
          <span>{{ t('mode_light') }}</span>
        </Button>
        <Button variant="ghost" size="sm" class="mode-seg-btn-shadcn" :class="{ active: currentMode === 'dark' }" @click="setMode('dark')">
          <Moon :size="14" />
          <span>{{ t('mode_dark') }}</span>
        </Button>
        <Button variant="ghost" size="sm" class="mode-seg-btn-shadcn" :class="{ active: currentMode === 'system' }" @click="setMode('system')">
          <Monitor :size="14" />
          <span>{{ tf('mode_system', '跟随系统') }}</span>
        </Button>
      </div>
    </div>

    <!-- 单击条目行为：持久化 clipsync-row-click-mode 并广播 CustomEvent -->
    <div class="sg-row">
      <div class="sg-label">
        <div class="sg-name">{{ en ? 'Single-click item' : '单击条目' }}</div>
        <div class="sg-hint">
          {{ en ? 'Choose whether clicking a row opens details or copies directly' : '设置点击剪贴板行是打开详情还是直接复制' }}
        </div>
      </div>
      <div class="mode-seg-shadcn">
        <button
          type="button"
          class="mode-seg-btn-shadcn row-click-btn"
          :class="{ active: rowClickMode === 'detail' }"
          @click="setRowClickMode('detail')"
        >
          {{ en ? 'Open detail' : '打开详情' }}
        </button>
        <button
          type="button"
          class="mode-seg-btn-shadcn row-click-btn"
          :class="{ active: rowClickMode === 'copy' }"
          @click="setRowClickMode('copy')"
        >
          {{ en ? 'Copy directly' : '直接复制' }}
        </button>
      </div>
    </div>

    <!-- 减少动画 -->
    <div class="sg-row">
      <div class="sg-label">
        <div class="sg-name">{{ t('sg_motion') }}</div>
        <div class="sg-hint">{{ t('sg_motion_h') }}</div>
      </div>
      <Switch :model-value="configStore.reduceMotion" @update:model-value="(v: boolean) => configStore.toggleReduceMotion(v)" />
    </div>

    <!-- 界面字号 -->
    <div class="sg-row">
      <div class="sg-label">
        <div class="sg-name">{{ t('ap_font_size') }}</div>
        <div class="sg-hint">{{ t('ap_font_size_h') }}</div>
      </div>
      <div class="ap-slider-wrap">
        <input
          type="range"
          class="ap-slider"
          min="80"
          max="140"
          step="5"
          :value="Math.round(configStore.fontScale * 100)"
          @input="configStore.setFontScale(Number(($event.target as HTMLInputElement).value) / 100)"
        />
        <span class="ap-slider-val">{{ Math.round(configStore.fontScale * 100) }}%</span>
      </div>
    </div>

    <!-- 界面字体 -->
    <div class="sg-row">
      <div class="sg-label">
        <div class="sg-name">{{ t('ap_font_family') }}</div>
        <div class="sg-hint">{{ t('ap_font_family_h') }}</div>
      </div>
      <div class="mode-seg-shadcn">
        <button
          v-for="opt in FONT_FAMILIES"
          :key="opt.v"
          type="button"
          class="mode-seg-btn-shadcn"
          :class="{ active: configStore.fontFamily === opt.v }"
          :style="opt.preview"
          @click="configStore.setFontFamily(opt.v)"
        >
          {{ t(opt.key) }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from '@/composables/useI18n'
import type { ThemeStyle } from '@/types'
import { useTheme, currentMode, themeSwatches, type AccentColor, type CanonicalThemeStyle } from '@/composables/useTheme'
import { useConfigStore } from '@/stores/configStore'
import Button from '@/components/ui/button/Button.vue'
import Switch from '@/components/ui/switch/Switch.vue'
import { ChevronRight, Check, Sun, Moon, Monitor } from 'lucide-vue-next'

const ROW_CLICK_MODE_KEY = 'clipsync-row-click-mode'
export type RowClickMode = 'detail' | 'copy'

function readRowClickMode(): RowClickMode {
  try {
    return localStorage.getItem(ROW_CLICK_MODE_KEY) === 'copy' ? 'copy' : 'detail'
  } catch {
    return 'detail'
  }
}

const { t, tf, currentLang } = useI18n()
const { currentStyle, currentAccent, allThemes, setStyle, setMode, setAccent, accentOptions } = useTheme()
const configStore = useConfigStore()

const emit = defineEmits<{
  'open-sub-page': [page: string]
}>()

const en = computed(() => currentLang.value === 'en')
const rowClickMode = ref<RowClickMode>(readRowClickMode())

function setRowClickMode(mode: RowClickMode) {
  rowClickMode.value = mode
  try {
    localStorage.setItem(ROW_CLICK_MODE_KEY, mode)
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new CustomEvent('clipsync:row-click-mode', { detail: mode }))
}

function swatchFor(value: ThemeStyle): (typeof themeSwatches)[CanonicalThemeStyle] {
  return themeSwatches[(value in themeSwatches ? value : 'clearline') as CanonicalThemeStyle]
}

const ACCENT_HEX: Record<Exclude<AccentColor, 'default'>, string> = {
  blue: '#2F66E3',
  violet: '#6D4AE8',
  emerald: '#0E8A64',
  amber: '#D98A16',
  graphite: '#27272A',
}
function accentSwatchColor(opt: AccentColor): string {
  return opt === 'default' ? 'var(--accent)' : ACCENT_HEX[opt]
}
function accentLabel(opt: AccentColor): string {
  const isEn = currentLang.value === 'en'
  const labels: Record<AccentColor, [string, string]> = {
    default: ['跟随皮肤', 'Skin default'],
    blue: ['品牌蓝', 'Brand blue'],
    violet: ['紫罗兰', 'Violet'],
    emerald: ['翡翠绿', 'Emerald'],
    amber: ['琥珀', 'Amber'],
    graphite: ['石墨单色', 'Graphite'],
  }
  return isEn ? labels[opt][1] : labels[opt][0]
}

const FONT_FAMILIES = [
  { v: 'default', key: 'font_default', preview: '' },
  { v: 'yahei', key: 'font_yahei', preview: 'font-family: "Microsoft YaHei", sans-serif' },
  { v: 'serif', key: 'font_serif', preview: 'font-family: Georgia, "Noto Serif SC", serif' },
  { v: 'kai', key: 'font_kai', preview: 'font-family: "KaiTi", "STKaiti", serif' },
]
</script>

<style scoped>
.settings-group {
  margin-bottom: 24px;
}
.sg-header {
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-tertiary);
  margin-bottom: 8px;
}
.sg-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  gap: 16px;
}
.sg-label {
  flex: 1;
  min-width: 0;
}
.sg-name {
  font-size: 14px;
  font-weight: 500;
}
.sg-hint {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 1px;
}
.sg-block {
  padding: 10px 14px 12px;
}
.sg-block-head {
  margin-bottom: 10px;
}
.ap-theme-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.ap-theme-card {
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  transition:
    border-color 180ms var(--ease),
    box-shadow 180ms var(--ease),
    transform 180ms var(--ease);
}
.ap-theme-card:hover {
  transform: translateY(-1px);
  box-shadow: var(--shadow-card);
}
.ap-theme-card.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent);
}
.ap-theme-preview {
  display: block;
  height: 58px;
  padding: 10px 10px 0;
}
.ap-theme-surface {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px 6px 0 0;
  font-size: 11px;
}
.ap-theme-surface i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  flex: none;
}
.ap-theme-surface b {
  font-weight: 600;
}
.ap-theme-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-primary);
}
.ap-check {
  color: var(--accent);
}
.ap-more-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-top: 8px;
  padding: 0;
  border: none;
  background: none;
  font-size: 12px;
  color: var(--accent);
  cursor: pointer;
}
.ap-accent-list {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ap-accent-dot {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid rgba(127, 127, 127, 0.25);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    transform 180ms var(--ease),
    box-shadow 180ms var(--ease);
}
.ap-accent-dot.is-default {
  background: var(--accent);
}
.ap-accent-dot.active {
  box-shadow: 0 0 0 2px var(--bg-surface), 0 0 0 4px var(--accent);
  transform: scale(1.05);
}
.mode-seg-shadcn {
  display: inline-flex;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-hover);
  flex-shrink: 0;
}
.mode-seg-btn-shadcn {
  background: transparent !important;
  border: none;
  border-radius: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    background-color 180ms var(--ease),
    color 180ms var(--ease),
    box-shadow 180ms var(--ease);
  white-space: nowrap;
  --tw-scale-x: 1;
  --tw-scale-y: 1;
}
.mode-seg-btn-shadcn:hover {
  color: var(--text-primary);
  background: var(--bg-active) !important;
}
.mode-seg-btn-shadcn.active {
  background: var(--bg-surface) !important;
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: var(--shadow-card);
}
.mode-seg-btn-shadcn:focus-visible {
  outline: none;
  box-shadow:
    0 0 0 2px var(--bg-surface),
    0 0 0 4px var(--ring);
}
.mode-seg-btn-shadcn:active {
  --tw-scale-x: 1;
  --tw-scale-y: 1;
}
.ap-slider-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.ap-slider {
  width: 160px;
  accent-color: var(--accent);
  cursor: pointer;
}
.ap-slider-val {
  font-size: 12px;
  color: var(--text-secondary);
  min-width: 40px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>
