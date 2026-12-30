import { parseColor } from '@/utils/colorFormat'

export type ContentKind = 'text' | 'code' | 'color' | 'link' | 'image' | 'file'

export interface ContentKindInput {
  type?: string
  content?: string
  contentKind?: string
}

const CODE_RE =
  /([{}[\]];?\s*$|\b(function|const|let|var|class|import|export|return|if|for|while|async|await)\s|^\s*(def |class |import |from |public |private |protected )|=>\s*[{(]|^\s*<\?xml\b|:\s*(string|number|boolean|void|any|null|undefined)\s)/m

/** 本地纯判断 contentKind（不依赖 T3 尚未合入的工具文件） */
export function resolveContentKind(input: ContentKindInput, textOverride?: string): ContentKind {
  const explicit = input.contentKind
  if (explicit && ['text', 'code', 'color', 'link', 'image', 'file'].includes(explicit)) {
    return explicit as ContentKind
  }
  if (input.type === 'image') return 'image'
  if (input.type === 'file') return 'file'
  const text = (textOverride ?? input.content ?? '').trim()
  if (!text) return 'text'
  if (/^https?:\/\/\S+$/i.test(text)) return 'link'
  if (parseColor(text)) return 'color'
  if (text.length <= 20000 && CODE_RE.test(text)) return 'code'
  return 'text'
}

/** JSON 格式化：合法 JSON 美化 2 空格缩进，否则返回 null */
export function formatJsonText(input: string): string | null {
  try {
    const parsed = JSON.parse(input)
    return JSON.stringify(parsed, null, 2)
  } catch {
    return null
  }
}

export interface HighlightSegment {
  text: string
  match: boolean
}

/**
 * OCR 命中片段拆分：命中 query 时截取前后 context 字上下文，并把命中词拆成 match=true 分片。
 * 仅供纯文本插值 / <mark>{{ seg.text }}</mark> 使用，绝不输出 HTML。
 */
export function buildOcrSegments(
  ocrText: string,
  query: string,
  context = 30,
): { matched: boolean; segments: HighlightSegment[] } {
  const text = String(ocrText || '').replace(/\s+/g, ' ').trim()
  const q = String(query || '').trim()
  if (!text) return { matched: false, segments: [] }
  const idx = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (idx < 0) {
    const fallback = text.length > 96 ? text.slice(0, 96) + '…' : text
    return { matched: false, segments: [{ text: fallback, match: false }] }
  }

  const start = Math.max(0, idx - context)
  const end = Math.min(text.length, idx + q.length + context)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < text.length ? '…' : ''
  const windowText = text.slice(start, end)
  const segments: HighlightSegment[] = []
  if (prefix) segments.push({ text: prefix, match: false })

  // 在窗口内按 query 全部拆分（忽略大小写），防止漏掉紧邻的第二次命中
  const lowerWindow = windowText.toLowerCase()
  const lowerQ = q.toLowerCase()
  let pos = 0
  while (pos < windowText.length) {
    const found = lowerWindow.indexOf(lowerQ, pos)
    if (found < 0) {
      segments.push({ text: windowText.slice(pos), match: false })
      break
    }
    if (found > pos) segments.push({ text: windowText.slice(pos, found), match: false })
    segments.push({ text: windowText.slice(found, found + q.length), match: true })
    pos = found + q.length
  }
  if (suffix) segments.push({ text: suffix, match: false })
  return { matched: true, segments }
}
