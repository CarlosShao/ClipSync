// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'

vi.hoisted(() => {
  const win = globalThis as unknown as { window: Window & typeof globalThis }
  if (win.window && !win.window.matchMedia) {
    win.window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof win.window.matchMedia
  }
})
vi.mock('@/lib/tauri', () => ({ setTitlebarMode: vi.fn().mockResolvedValue(undefined) }))

describe('useTheme 4 主题收敛与强调色', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.className = ''
    document.documentElement.removeAttribute('style')
    vi.resetModules()
  })

  async function freshTheme(initialStore?: Record<string, string>) {
    localStorage.clear()
    for (const [k, v] of Object.entries(initialStore || {})) localStorage.setItem(k, v)
    vi.resetModules()
    return import('../useTheme')
  }

  it('allThemes 只返回 4 个新精修风格，标签含中文名', async () => {
    const m = await freshTheme()
    expect(m.useTheme().allThemes.map((t) => t.value)).toEqual(['clearline', 'obsidian', 'paper', 'mono'])
    expect(m.useTheme().allThemes.length).toBe(4)
  })

  const legacyCases: Array<[string, string, string]> = [
    ['vercel', 'mono', 'theme-vercel'],
    ['linear', 'obsidian', 'theme-raycast'],
    ['raycast', 'obsidian', 'theme-raycast'],
    ['notion', 'paper', 'theme-notion'],
    ['apple', 'clearline', 'theme-clearline'],
    ['arc', 'clearline', 'theme-clearline'],
    ['clipsync', 'clearline', 'theme-clearline'],
  ]

  for (const [oldVal, expected, cls] of legacyCases) {
    it(`旧主题 ${oldVal} 映射到 ${expected}（根 class ${cls}）并持久化映射结果`, async () => {
      const m = await freshTheme({ 'clipsync-theme-style': oldVal, 'clipsync-theme-migrated-clearline': '1' })
      expect(m.currentStyle.value).toBe(expected)
      expect(document.documentElement.classList.contains(cls)).toBe(true)
      expect(localStorage.getItem('clipsync-theme-style')).toBe(expected)
    })
  }

  it('非法值默认 clearline；已有新主题不被一次性迁移标记重置', async () => {
    const bad = await freshTheme({ 'clipsync-theme-style': 'neon-pink' })
    expect(bad.currentStyle.value).toBe('clearline')
    const chosen = await freshTheme({ 'clipsync-theme-style': 'obsidian' })
    expect(chosen.currentStyle.value).toBe('obsidian')
  })

  it('切换主题移除全部旧 class 并应用新主题别名与 mode class', async () => {
    const m = await freshTheme()
    const { setStyle, setMode } = m.useTheme()
    setStyle('paper')
    await nextTick()
    expect(document.documentElement.classList.contains('theme-notion')).toBe(true)
    expect(document.documentElement.classList.contains('theme-clearline')).toBe(false)
    setMode('dark')
    await nextTick()
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    setStyle('obsidian')
    await nextTick()
    expect(document.documentElement.classList.contains('theme-raycast')).toBe(true)
    expect(document.documentElement.classList.contains('theme-notion')).toBe(false)
  })

  it('强调色切换写根 --accent/--accent-fg/派生变量并持久化，default 清除覆盖', async () => {
    const m = await freshTheme()
    const { setAccent } = m.useTheme()
    setAccent('violet')
    await nextTick()
    const root = document.documentElement
    expect(root.style.getPropertyValue('--accent')).toBeTruthy()
    expect(root.style.getPropertyValue('--accent-hover')).toContain('color-mix')
    expect(root.style.getPropertyValue('--accent-fg')).toBeTruthy()
    expect(localStorage.getItem('clipsync-accent-color')).toBe('violet')

    setAccent('default')
    await nextTick()
    expect(root.style.getPropertyValue('--accent')).toBe('')
    expect(localStorage.getItem('clipsync-accent-color')).toBe('default')
  })
})
