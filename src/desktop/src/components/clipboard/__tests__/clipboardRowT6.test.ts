// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, type Component } from 'vue'
import type { ClipItem } from '@/composables/useClipboard'
import zh from '@/locales/zh.json'
import en from '@/locales/en.json'

vi.mock('@/components/fx/useReducedMotion', () => ({
  useReducedMotion: () => computed(() => true),
}))

vi.mock('@/composables/useClipItemDisplay', () => ({
  useClipItemDisplay: () => ({
    isItemVisible: () => true,
    displayContent: (it: ClipItem) => it.content,
    formatContent: (it: ClipItem) => it.content,
    timeAgo: () => 'now',
    getTypeLabel: (t: string) => t.toUpperCase(),
    formatExpiryShort: () => '1h',
    hasLocalPath: () => false,
  }),
}))

vi.mock('../FavoriteStarCell.vue', () => ({
  default: defineComponent({ render: () => h('span', { class: 'fav-stub' }) }),
}))

import ClipboardTableRow from '../ClipboardTableRow.vue'

const baseItem: ClipItem = {
  id: 'srv-1',
  type: 'text',
  content: 'hello clipboard',
  timestamp: Date.now(),
}

function mountRow(overrides: Partial<Record<string, unknown>> = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const emitted: Record<string, unknown[][]> = {}
  const record = (name: string) => (...args: unknown[]) => {
    ;(emitted[name] ||= []).push(args)
  }
  const app = createApp({
    render: () =>
      h(ClipboardTableRow as Component, {
        item: baseItem,
        focused: false,
        isArchive: false,
        moreOpenId: null,
        selecting: false,
        onCopy: record('copy'),
        onClick: record('click'),
        onDblclick: record('dblclick'),
        ...overrides,
      }),
  })
  app.mount(host)
  return {
    host,
    emitted,
    unmount: () => {
      app.unmount()
      host.remove()
    },
  }
}

describe('ClipboardTableRow T6：一键复制、单击模式与 locale', () => {
  beforeEach(() => {
    localStorage.clear()
  })
  afterEach(() => {
    localStorage.clear()
    vi.useRealTimers()
  })

  it('常驻一键复制按钮存在，点击 emit copy 而不触发行详情 click', async () => {
    const m = mountRow()
    const btn = m.host.querySelector('.row-copy-btn') as HTMLButtonElement
    expect(btn).toBeTruthy()
    btn.click()
    await nextTick()
    expect(m.emitted.copy?.length).toBe(1)
    expect(m.emitted.click).toBeUndefined()
    m.unmount()
  })

  it("默认 'detail' 单击 emit click；切到 'copy' 后单击经 timer emit copy 且双击不重复复制", async () => {
    const m = mountRow()
    ;(m.host.querySelector('.clip-item') as HTMLElement).click()
    await nextTick()
    expect(m.emitted.click?.length).toBe(1)

    vi.useFakeTimers()
    localStorage.setItem('clipsync-row-click-mode', 'copy')
    window.dispatchEvent(new CustomEvent('clipsync:row-click-mode', { detail: 'copy' }))
    await nextTick()

    const row = m.host.querySelector('.clip-item') as HTMLElement
    row.click()
    // 220ms 内双击：取消单击 timer，仅 emit 一次 dblclick
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    vi.advanceTimersByTime(300)
    expect(m.emitted.copy?.length ?? 0).toBe(0)
    expect(m.emitted.dblclick?.length).toBe(1)

    // 纯单击 220ms 后 emit copy
    row.click()
    vi.advanceTimersByTime(230)
    expect(m.emitted.copy?.length).toBe(1)
    m.unmount()
  })

  it('颜色卡与代码卡渲染，隐私面纱类名 .code-content 保留，OCR <mark> 纯插值不解析 HTML', () => {
    const codeRow = mountRow({ item: { ...baseItem, content: 'const x: number = 1;\nexport default x' } })
    expect(codeRow.host.querySelector('.code-content')).toBeTruthy()
    codeRow.unmount()

    const colorRow = mountRow({ item: { ...baseItem, content: '#3366ff' } })
    expect(colorRow.host.querySelector('.color-swatch')).toBeTruthy()
    colorRow.unmount()

    const ocrItem = {
      ...baseItem,
      type: 'image',
      content: '',
      ocrText: '图内含有 <b>加粗标签</b> 与关键词 target 结尾',
    } as ClipItem
    const ocrRow = mountRow({ item: ocrItem, searchQuery: 'target' })
    const mark = ocrRow.host.querySelector('.ocr-snippet mark')
    expect(mark?.textContent).toBe('target')
    expect(ocrRow.host.querySelector('.ocr-snippet b')).toBeNull()
    ocrRow.unmount()
  })

  it('zh.json 与 en.json 键集合完全一致且含新增稳定 key', () => {
    const zk = Object.keys(zh)
    const ek = Object.keys(en)
    expect(zk.length).toBe(ek.length)
    expect(zk.every((k) => k in en)).toBe(true)
    expect(ek.every((k) => k in zh)).toBe(true)
    expect(zh).toHaveProperty('row_copy_hint')
    expect(zh).toHaveProperty('stack_title')
    expect(zh).toHaveProperty('ocr_in_image')
    expect(zh).toHaveProperty('search_ph_clip')
  })
})
