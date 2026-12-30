import { ref, computed, watch } from 'vue'
import type { ThemeStyle, ThemeMode } from '@/types'
import { setTitlebarMode } from '@/lib/tauri'

export type CanonicalThemeStyle = 'clearline' | 'obsidian' | 'paper' | 'mono'
export type AccentColor = 'default' | 'blue' | 'violet' | 'emerald' | 'amber' | 'graphite'

const THEME_STYLE_KEY = 'clipsync-theme-style'
const THEME_MODE_KEY = 'clipsync-theme-mode'
const ACCENT_COLOR_KEY = 'clipsync-accent-color'
const THEME_MIGRATED_KEY = 'clipsync-theme-migrated-clearline'

/** 旧 8 主题 → 4 精修主题的映射（SPEC §5.2） */
const LEGACY_STYLE_MAP: Record<string, CanonicalThemeStyle> = {
  clearline: 'clearline',
  obsidian: 'obsidian',
  paper: 'paper',
  mono: 'mono',
  vercel: 'mono',
  linear: 'obsidian',
  raycast: 'obsidian',
  notion: 'paper',
  apple: 'clearline',
  arc: 'clearline',
  clipsync: 'clearline',
}

/** 新 4 风格映射到既有 CSS 主题 class（保留 theme-raycast/notion/vercel 作为实现别名） */
const STYLE_CLASS_MAP: Record<CanonicalThemeStyle, string> = {
  clearline: 'theme-clearline',
  obsidian: 'theme-raycast',
  paper: 'theme-notion',
  mono: 'theme-vercel',
}

const ALL_THEME_CLASSES = [
  'theme-clearline',
  'theme-obsidian',
  'theme-paper',
  'theme-mono',
  'theme-vercel',
  'theme-clipsync',
  'theme-notion',
  'theme-linear',
  'theme-apple',
  'theme-raycast',
  'theme-arc',
]

export function normalizeThemeStyle(raw: string | null | undefined): CanonicalThemeStyle {
  return (raw && LEGACY_STYLE_MAP[raw]) || 'clearline'
}

export function themeClassFor(style: CanonicalThemeStyle): string {
  return STYLE_CLASS_MAP[style]
}

const ACCENT_PRESETS: Record<
  Exclude<AccentColor, 'default'>,
  { color: string; fg: string; darkColor?: string; darkFg?: string }
> = {
  blue: { color: '#2F66E3', fg: '#ffffff', darkColor: '#6B95FF', darkFg: '#0B132B' },
  violet: { color: '#6D4AE8', fg: '#ffffff', darkColor: '#9B86FF', darkFg: '#15102E' },
  emerald: { color: '#0E8A64', fg: '#ffffff', darkColor: '#34B388', darkFg: '#071C15' },
  amber: { color: '#D98A16', fg: '#1E1405', darkColor: '#E8A33D', darkFg: '#1E1405' },
  graphite: { color: '#27272A', fg: '#ffffff', darkColor: '#E4E4E7', darkFg: '#18181B' },
}

function initialStyle(): CanonicalThemeStyle {
  const raw = localStorage.getItem(THEME_STYLE_KEY)
  const normalized = normalizeThemeStyle(raw)
  // 迁移标记只写一次；用户已选的 4 新主题绝不被重置，旧值映射后立即持久化
  if (raw && raw !== normalized) localStorage.setItem(THEME_STYLE_KEY, normalized)
  if (!localStorage.getItem(THEME_MIGRATED_KEY)) localStorage.setItem(THEME_MIGRATED_KEY, '1')
  return normalized
}

function initialAccent(): AccentColor {
  const raw = localStorage.getItem(ACCENT_COLOR_KEY) as AccentColor | null
  return raw === 'default' || (raw && raw in ACCENT_PRESETS) ? raw : 'default'
}

// Live-tracked system color-scheme preference (used when mode === 'system')
const systemColorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
const systemPrefersDark = ref(systemColorSchemeQuery.matches)
systemColorSchemeQuery.addEventListener('change', (e) => {
  systemPrefersDark.value = e.matches
})

export const currentStyle = ref<CanonicalThemeStyle>(initialStyle())
export const currentAccent = ref<AccentColor>(initialAccent())

// Persisted user preference: 'light' | 'dark' | 'system' (default 'light' keeps backward compat)
const storedMode = localStorage.getItem(THEME_MODE_KEY) as ThemeMode | null
export const currentMode = ref<ThemeMode>(
  storedMode === 'light' || storedMode === 'dark' || storedMode === 'system' ? storedMode : 'light',
)

// The mode actually applied to the DOM — 'system' resolves to the OS preference
export const resolvedMode = computed<'light' | 'dark'>(() =>
  currentMode.value === 'system' ? (systemPrefersDark.value ? 'dark' : 'light') : currentMode.value,
)

const allThemes: { value: ThemeStyle; label: string; previewColor: string }[] = [
  { value: 'clearline', label: '澄明 Clearline', previewColor: '#2F62D8' },
  { value: 'obsidian', label: '墨曜 Obsidian', previewColor: '#121418' },
  { value: 'paper', label: '纸间 Paper', previewColor: '#F6F4EF' },
  { value: 'mono', label: '原色 Mono', previewColor: '#111111' },
]

/** 主题预览四色：预览卡片直接内联 bg/surface/accent/text，不再靠猜渐变 */
export const themeSwatches: Record<CanonicalThemeStyle, { bg: string; surface: string; accent: string; text: string }> = {
  clearline: { bg: '#F7F8FA', surface: '#FFFFFF', accent: '#2F62D8', text: '#1D2430' },
  obsidian: { bg: '#0B0C0F', surface: '#171A20', accent: '#8DB4FF', text: '#F2F4F8' },
  paper: { bg: '#F6F4EF', surface: '#FDFCF9', accent: '#2F6A52', text: '#262523' },
  mono: { bg: '#FAFAFA', surface: '#FFFFFF', accent: '#111111', text: '#111111' },
}

const ACCENT_VARS = ['--accent', '--accent-hover', '--accent-light', '--accent-bg', '--accent-fg', '--accent-rgb']

function hexToRgbTriplet(hex: string): string {
  const n = parseInt(hex.replace('#', ''), 16)
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`
}

function applyAccent(html: HTMLElement) {
  const key = currentAccent.value
  if (key === 'default' || !ACCENT_PRESETS[key]) {
    ACCENT_VARS.forEach((v) => html.style.removeProperty(v))
    return
  }
  const p = ACCENT_PRESETS[key]
  const dark = resolvedMode.value === 'dark'
  const color = dark && p.darkColor ? p.darkColor : p.color
  const fg = dark && p.darkFg ? p.darkFg : p.fg
  const mixTarget = dark ? '#ffffff' : '#000000'
  html.style.setProperty('--accent', color)
  html.style.setProperty('--accent-rgb', hexToRgbTriplet(color))
  html.style.setProperty('--accent-fg', fg)
  html.style.setProperty('--accent-hover', `color-mix(in srgb, ${color} 86%, ${mixTarget})`)
  html.style.setProperty('--accent-light', `color-mix(in srgb, ${color} 12%, transparent)`)
  html.style.setProperty('--accent-bg', `color-mix(in srgb, ${color} 14%, ${dark ? '#14171d' : '#ffffff'})`)
}

function applyTheme() {
  const html = document.documentElement
  const canonical = normalizeThemeStyle(currentStyle.value)
  if (currentStyle.value !== canonical) currentStyle.value = canonical
  const themeClass = themeClassFor(canonical)

  ALL_THEME_CLASSES.forEach((c) => html.classList.remove(c))
  html.classList.remove('light', 'dark')
  html.classList.add(themeClass, resolvedMode.value)

  localStorage.setItem(THEME_STYLE_KEY, canonical)
  localStorage.setItem(THEME_MODE_KEY, currentMode.value)
  localStorage.setItem(ACCENT_COLOR_KEY, currentAccent.value)
  applyAccent(html)

  // Sync Tauri title bar
  try {
    const r = setTitlebarMode(resolvedMode.value === 'dark') as unknown as Promise<unknown>
    if (r && typeof r.catch === 'function') r.catch(() => {})
  } catch {
    /* desktop only */
  }
}

// Auto-apply when style, accent or mode changes, or when the OS preference flips in 'system' mode
watch([currentStyle, currentMode, currentAccent, systemPrefersDark], applyTheme, { immediate: true })

export function useTheme() {
  return {
    currentStyle,
    currentAccent,
    currentMode,
    resolvedMode,
    allThemes,
    accentOptions: ['default', 'blue', 'violet', 'emerald', 'amber', 'graphite'] as AccentColor[],
    setStyle: (s: ThemeStyle) => {
      currentStyle.value = normalizeThemeStyle(s)
    },
    setAccent: (a: AccentColor) => {
      currentAccent.value = a
    },
    toggleMode: () => {
      currentMode.value = resolvedMode.value === 'dark' ? 'light' : 'dark'
    },
    setMode: (m: ThemeMode) => {
      currentMode.value = m
    },
  }
}
