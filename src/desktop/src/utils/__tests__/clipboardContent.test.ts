// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { detectContentKind, ocrHighlightParts, ocrSnippet } from '../clipboardContent'

describe('detectContentKind', () => {
  it('file/image 显式类型优先', () => {
    expect(detectContentKind({ type: 'file', content: 'https://a.com' })).toBe('file')
    expect(detectContentKind({ type: 'image', content: '#ff0000' })).toBe('image')
  })

  it('纯 URL → link', () => {
    expect(detectContentKind({ type: 'text', content: '  https://example.com/foo?q=1  ' })).toBe('link')
    expect(detectContentKind({ type: 'text', content: 'http://localhost:3000' })).toBe('link')
  })

  it('#RGB / #RRGGBB / rgb() / rgba() / hsl() → color', () => {
    for (const c of ['#fff', '#A1B2C3', 'rgb(255, 0, 0)', 'rgba(0, 128, 255, 0.5)', 'hsl(210, 50%, 40%)']) {
      expect(detectContentKind({ type: 'text', content: c }), c).toBe('color')
    }
    expect(detectContentKind({ type: 'text', content: '背景色是 #ff0000 很不错' })).toBe('text')
  })

  it('代码特征 → code，普通文本 → text', () => {
    expect(detectContentKind({ type: 'text', content: 'const foo = (x) => { return x + 1 }' })).toBe('code')
    expect(detectContentKind({ type: 'text', content: '{"a": 1, "b": [2, 3]}' })).toBe('code')
    expect(detectContentKind({ type: 'text', content: '今天天气不错' })).toBe('text')
  })
})

describe('ocrHighlightParts / ocrSnippet', () => {
  it('按 query 切分高亮片段且 XSS 只作为纯字符串返回', () => {
    const evil = '<img src=x onerror=alert(1)> keyword <script>alert(2)</script>'
    const parts = ocrHighlightParts(evil, 'keyword')
    expect(parts).toEqual([
      { text: '<img src=x onerror=alert(1)> ', hit: false },
      { text: 'keyword', hit: true },
      { text: ' <script>alert(2)</script>', hit: false },
    ])
    // 返回结构不含任何 HTML 标签字符串拼接属性，纯 text
    expect(parts.every((p) => typeof p.text === 'string')).toBe(true)
  })

  it('正则特殊字符 query 不抛异常，空值安全', () => {
    expect(ocrHighlightParts('a+b 和 A+B', 'a+b')).toEqual([
      { text: 'a+b', hit: true },
      { text: ' 和 ', hit: false },
      { text: 'A+B', hit: true },
    ])
    expect(ocrHighlightParts('', 'x')).toEqual([])
    expect(ocrHighlightParts('hello', '')).toEqual([{ text: 'hello', hit: false }])
  })

  it('ocrSnippet 提取命中上下文', () => {
    expect(ocrSnippet('prefix '.repeat(20) + 'invoice-no-42' + ' suffix'.repeat(20), 'INVOICE-NO-42')).toContain('invoice-no-42')
  })
})
