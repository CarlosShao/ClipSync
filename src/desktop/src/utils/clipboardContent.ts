import { detectContentType } from '@/composables/useClipItemDisplay'

export type ContentKind = 'text' | 'code' | 'color' | 'link' | 'image' | 'file'

const COLOR_RE = /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?(?:\s*,\s*[\d.]+%?)?\s*\)|hsla?\(\s*[\d.]+(?:deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%(?:\s*,\s*[\d.]+%?)?\s*\))$/i
const URL_RE = /^https?:\/\/\S+$/i

export function detectContentKind(item: {
  type?: string
  contentType?: string
  content?: string
  preview?: string
}): ContentKind {
  const rawType = item.type || item.contentType || ''
  if (rawType === 'file') return 'file'
  if (rawType === 'image') return 'image'
  if (rawType === 'link') return 'link'
  const text = String(item.content || item.preview || '').trim()
  if (!text) return 'text'
  if (URL_RE.test(text)) return 'link'
  if (COLOR_RE.test(text)) return 'color'
  try {
    if (detectContentType(text) === 'code') return 'code'
  } catch {
    /* fallback */
  }
  if (/^\s*[{[]/.test(text) && /[}\]]\s*$/.test(text)) {
    try {
      JSON.parse(text)
      return 'code'
    } catch {
      /* not json */
    }
  }
  return 'text'
}

/** 纯文本分片高亮（返回数组供渲染，绝不拼 HTML，防 XSS） */
export function ocrHighlightParts(
  text: string | undefined | null,
  query: string | undefined | null,
): Array<{ text: string; hit: boolean }> {
  const src = text || ''
  const q = (query || '').trim()
  if (!src) return []
  if (!q) return [{ text: src, hit: false }]
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let re: RegExp
  try {
    re = new RegExp(escaped, 'gi')
  } catch {
    return [{ text: src, hit: false }]
  }
  const parts: Array<{ text: string; hit: boolean }> = []
  let last = 0
  for (const m of src.matchAll(re)) {
    const idx = m.index ?? 0
    if (idx > last) parts.push({ text: src.slice(last, idx), hit: false })
    parts.push({ text: m[0], hit: true })
    last = idx + m[0].length
  }
  if (last < src.length) parts.push({ text: src.slice(last), hit: false })
  return parts.length ? parts : [{ text: src, hit: false }]
}

/** 从 OCR 文本中提取命中 query 的摘要片段（无命中时取开头） */
export function ocrSnippet(text: string | undefined | null, query?: string, maxLen = 120): string {
  const src = (text || '').replace(/\s+/g, ' ').trim()
  if (!src) return ''
  const q = (query || '').trim().toLowerCase()
  if (!q) return src.slice(0, maxLen)
  const idx = src.toLowerCase().indexOf(q)
  if (idx < 0) return src.slice(0, maxLen)
  const start = Math.max(0, idx - 24)
  return src.slice(start, start + maxLen)
}
