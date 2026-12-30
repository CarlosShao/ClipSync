<script setup lang="ts">
import { useI18n } from '@/composables/useI18n'
import { useTheme, themeSwatches, type AccentColor, type CanonicalThemeStyle } from '@/composables/useTheme'
import type { ThemeStyle } from '@/types'
import { Check, Monitor } from 'lucide-vue-next'

const { t, tf, currentLang } = useI18n()
const { currentStyle, currentAccent, currentMode, allThemes, accentOptions, setStyle, setMode, setAccent } = useTheme()
const emit = defineEmits<{ back: [] }>()

const ACCENT_HEX: Record<Exclude<AccentColor, 'default'>, string> = {
  blue: '#2F66E3',
  violet: '#6D4AE8',
  emerald: '#0E8A64',
  amber: '#D98A16',
  graphite: '#27272A',
}
function swatchFor(value: ThemeStyle) {
  return themeSwatches[(value in themeSwatches ? value : 'clearline') as CanonicalThemeStyle]
}
function accentSwatchColor(opt: AccentColor) {
  return opt === 'default' ? 'var(--accent)' : ACCENT_HEX[opt]
}
</script>

<template>
  <div>
    <h3 class="sp-title">{{ t('sg_theme') }}</h3>
    <p class="sp-desc">{{ t('sg_theme_h') }}</p>
    <div class="theme-card mode-card" :class="{ active: currentMode === 'system' }" @click="setMode('system')">
      <div class="theme-preview mode-preview">
        <Monitor :size="18" />
        <span class="mode-preview-text">{{ tf('mode_system', '跟随系统') }}</span>
      </div>
      <div class="theme-name">
        {{ currentLang === 'en' ? 'Automatically match OS light/dark preference' : '自动跟随操作系统的亮暗偏好' }}
        <Check v-if="currentMode === 'system'" :size="14" class="theme-check" />
      </div>
    </div>
    <div class="theme-grid">
      <div
        v-for="theme in allThemes"
        :key="theme.value"
        class="theme-card"
        :class="{ active: currentStyle === theme.value }"
        @click="setStyle(theme.value as ThemeStyle)"
      >
        <div class="theme-preview" :style="{ background: swatchFor(theme.value).bg, color: swatchFor(theme.value).text }">
          <div class="tp-surface" :style="{ background: swatchFor(theme.value).surface }">
            <span class="tp-pill" :style="{ background: swatchFor(theme.value).accent }" />
            <span>{{ theme.label.split(' ')[0] }}</span>
          </div>
        </div>
        <div class="theme-name">
          {{ theme.label }}
          <Check v-if="currentStyle === theme.value" :size="14" class="theme-check" />
        </div>
      </div>
    </div>

    <h3 class="sp-title sp-accent-title">{{ currentLang === 'en' ? 'Accent color' : '强调色' }}</h3>
    <div class="sp-accent-row">
      <button
        v-for="opt in accentOptions"
        :key="opt"
        type="button"
        class="sp-accent-btn"
        :class="{ active: currentAccent === opt }"
        @click="setAccent(opt)"
      >
        <i class="sp-accent-dot" :style="{ background: accentSwatchColor(opt) }" />
        <span v-if="opt === 'default'">{{ currentLang === 'en' ? 'Default' : '跟随皮肤' }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.sp-title {
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 4px;
}
.sp-desc {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 16px;
}
.theme-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}
.mode-card {
  margin-bottom: 12px;
}
.mode-preview {
  color: var(--text-primary);
  background: var(--bg-hover);
  gap: 8px;
}
.mode-preview-text {
  font-size: 13px;
  font-weight: 600;
}
.theme-card {
  border: 2px solid transparent;
  border-radius: var(--radius-md);
  overflow: hidden;
  cursor: pointer;
  transition:
    border-color 180ms var(--ease),
    box-shadow 180ms var(--ease);
  background: var(--bg-surface);
}
.theme-card:hover {
  border-color: var(--border-focus);
}
.theme-card.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.theme-preview {
  height: 64px;
  width: 100%;
  display: flex;
  align-items: flex-end;
  padding: 10px 12px 0;
}
.tp-surface {
  width: 100%;
  height: 100%;
  border-radius: 8px 8px 0 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
}
.tp-pill {
  width: 16px;
  height: 16px;
  border-radius: 4px;
}
.theme-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
}
.theme-check {
  color: var(--accent);
  flex-shrink: 0;
}
.sp-accent-title {
  margin-top: 20px;
}
.sp-accent-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.sp-accent-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition:
    border-color 180ms var(--ease),
    color 180ms var(--ease),
    box-shadow 180ms var(--ease);
}
.sp-accent-btn.active {
  border-color: var(--accent);
  color: var(--text-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 15%, transparent);
}
.sp-accent-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
}
</style>
