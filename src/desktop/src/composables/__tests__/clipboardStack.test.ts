import { describe, expect, it, vi } from 'vitest'
import type { ClipItem } from '@/composables/useClipboard'
import { createClipboardStack } from '../useClipboardStack'
import { buildOcrSegments, resolveContentKind } from '@/components/clipboard/rich/contentKind'

function item(id: string, content = `text-${id}`, extra: Partial<ClipItem> = {}): ClipItem {
  return { id, type: 'text', content, timestamp: Date.now(), ...extra }
}

describe('useClipboardStack (内存粘贴队列)', () => {
  it('去重 id 与内容、过滤锁定条目，上限 10 条且超出丢最旧并修正游标', () => {
    const copyItem = vi.fn(async () => true)
    const stack = createClipboardStack({ copyItem })
    expect(stack.addItem(item('1', 'hello'))).toBe(true)
    expect(stack.addItem(item('1', 'other'))).toBe(false)
    expect(stack.addItem(item('2', 'hello'))).toBe(false)
    expect(stack.addItem(item('locked', 'secret', { metadata: { protected: true } }), )).toBe(false)

    for (let i = 2; i <= 12; i++) stack.addItem(item(String(i)))
    expect(stack.items.value.length).toBe(10)
    expect(stack.items.value.some((e) => e.id === '1')).toBe(false)
    expect(stack.items.value[0].id).toBe('3')
  })

  it('copyNext 调用原始 item 并前进，末尾循环回 0 返回 wrapped', async () => {
    const copyItem = vi.fn(async (_it: ClipItem) => true)
    const stack = createClipboardStack({ copyItem })
    stack.addItem(item('a', 'A'))
    stack.addItem(item('b', 'B'))
    stack.moveCursor(0)

    const r1 = await stack.copyNext()
    expect(r1).toEqual({ ok: true, wrapped: false })
    expect(copyItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
    expect(stack.cursor.value).toBe(1)

    const r2 = await stack.copyNext({ advance: true })
    expect(r2.wrapped).toBe(true)
    expect(stack.cursor.value).toBe(0)

    await stack.copyNext({ advance: false })
    expect(stack.cursor.value).toBe(0)
  })

  it('复制失败不前进；删除当前/前项索引修正；reset/clear/moveCursor 正常', async () => {
    const copyItem = vi.fn(async (_it: ClipItem) => false)
    const stack = createClipboardStack({ copyItem })
    stack.addItem(item('a'))
    stack.addItem(item('b'))
    stack.addItem(item('c'))
    stack.moveCursor(1)

    expect((await stack.copyNext()).ok).toBe(false)
    expect(stack.cursor.value).toBe(1)

    stack.removeAt(0) // 删当前之前的项 → cursor 前移一位保持同一项
    expect(stack.cursor.value).toBe(0)
    expect(stack.items.value[0].id).toBe('b')

    stack.moveCursor(2)
    stack.removeAt(2) // 删末尾当前项 → cursor 回绕合法范围
    expect(stack.cursor.value).toBe(0)

    stack.moveCursor(1)
    stack.reset()
    expect(stack.cursor.value).toBe(0)

    stack.clear()
    expect(stack.items.value).toEqual([])
    expect(stack.cursor.value).toBe(0)
    expect(stack.enabled.value).toBe(false)
    stack.toggle()
    expect(stack.enabled.value).toBe(true)
  })
})

describe('OCR 高亮分片与 contentKind 纯函数', () => {
  it('命中 query 时截取上下文并拆出 match=true 片段，标签按纯文本保留', () => {
    const text = '前置文字'.repeat(20) + '图内<img src=x onerror=alert(1)>标签' + '后置内容'.repeat(20)
    const res = buildOcrSegments(text, '<img', 40)
    expect(res.matched).toBe(true)
    expect(res.segments.some((s) => s.match && s.text === '<img')).toBe(true)
    expect(res.segments.every((s) => typeof s.text === 'string')).toBe(true)
    expect(res.segments.map((s) => s.text).join('')).toContain('onerror=alert(1)>')
  })

  it('未命中返回截断纯文本片段；空 query 不高亮', () => {
    expect(buildOcrSegments('短文本', '不存在').matched).toBe(false)
    const emptyQ = buildOcrSegments('abc', '')
    expect(emptyQ.matched).toBe(false)
  })

  it('resolveContentKind 区分 link/color/code/image/file/text，并尊重显式 contentKind', () => {
    expect(resolveContentKind({ type: 'link', content: 'https://example.com/a?b=1' })).toBe('link')
    expect(resolveContentKind({ type: 'text', content: '#3b82f6' })).toBe('color')
    expect(resolveContentKind({ type: 'text', content: 'const a: number = 1;\nexport default a' })).toBe('code')
    expect(resolveContentKind({ type: 'image', content: '' })).toBe('image')
    expect(resolveContentKind({ type: 'file', content: '{}' })).toBe('file')
    expect(resolveContentKind({ type: 'text', content: '今天天气不错' })).toBe('text')
    expect(resolveContentKind({ type: 'text', content: '#fff', contentKind: 'code' })).toBe('code')
  })
})
