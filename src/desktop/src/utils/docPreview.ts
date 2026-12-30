// === 文档预览纯函数辅助（Markdown/代码高亮/文件类型检测/TOC 提取）===
import { marked } from 'marked'
import hljs from 'highlight.js'
import { sanitizeHtml } from './html'

// Configure marked once for the preview pipeline
marked.setOptions({
  gfm: true,
  breaks: false,
})

/** Render markdown to HTML with heading anchors for TOC */
export function renderMarkdown(text: string): string {
  if (!text) return ''
  try {
    // Custom renderer: add id to headings for TOC anchor links
    const seenIds = new Set<string>()
    const renderer = new marked.Renderer()
    renderer.heading = function ({ text, depth }: { text: string; depth: number }) {
      // 与 extractToc 同源归一：去内联标记/HTML 标签 → 解基础实体 → 同一套 slug，
      // 再做同样的去重后缀，保证目录项 id 与正文锚点一一对应
      const raw = String(text)
        .replace(/<[^>]+>/g, '')
        .replace(
          /&amp;|&lt;|&gt;|&quot;|&#39;/g,
          (s) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[s] || s,
        )
        .replace(/[*_`]/g, '')
      let id = raw
        .toLowerCase()
        .replace(/[^\w\u4e00-\u9fff]+/g, '-')
        .replace(/^-|-$/g, '')
      if (seenIds.has(id)) {
        let n = 1
        while (seenIds.has(`${id}-${n}`)) n++
        id = `${id}-${n}`
      }
      seenIds.add(id)
      return `<h${depth} id="${id}">${text}</h${depth}>`
    }
    // marked 默认直通内嵌原始 HTML（无 sanitize 选项），内容可能来自其它同步设备，
    // 必须先过 DOMPurify 再交给 v-html，否则构成存储型 XSS
    return sanitizeHtml(marked.parse(text, { renderer }) as string)
  } catch (e) {
    console.error('[Preview] marked.parse error:', e)
    return text.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
  }
}

/** Detect file type from filename extension */
export function detectFileType(
  filename: string,
): 'markdown' | 'code' | 'text' | 'docx' | 'excel' | 'pptx' | 'pdf' | 'image' | 'unsupported' {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  if (['md', 'markdown', 'mdx', 'rst'].includes(ext)) return 'markdown'
  if (
    [
      'js',
      'ts',
      'jsx',
      'tsx',
      'py',
      'java',
      'go',
      'rs',
      'c',
      'cpp',
      'h',
      'cs',
      'html',
      'css',
      'scss',
      'less',
      'json',
      'yaml',
      'yml',
      'xml',
      'toml',
      'sql',
      'sh',
      'bash',
      'zsh',
      'ps1',
      'bat',
      'cmd',
      'rb',
      'php',
      'swift',
      'kt',
      'scala',
      'r',
      'lua',
      'vim',
      'dockerfile',
      'makefile',
      'ini',
      'env',
      'vue',
      'svelte',
      'dart',
      'ex',
      'exs',
      'clj',
      'hs',
      'nim',
      'zig',
      'wasm',
      'proto',
      'graphql',
      'tf',
      'hcl',
      'erl',
      'ml',
      'mli',
      'f90',
      'f95',
    ].includes(ext)
  )
    return 'code'
  if (['txt', 'log', 'csv', 'tsv', 'cfg', 'conf', 'properties', 'tex', 'latex', 'org'].includes(ext)) return 'text'
  if (['doc', 'docx', 'pages', 'key', 'numbers', 'odt', 'rtf'].includes(ext)) return 'docx'
  if (['xls', 'xlsx', 'xlsm', 'xlsb'].includes(ext)) return 'excel'
  if (['ppt', 'pptx'].includes(ext)) return 'pptx'
  if (['pdf', 'epub', 'mobi', 'azw3', 'djvu'].includes(ext)) return 'pdf'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tiff', 'avif', 'heic'].includes(ext)) return 'image'
  return 'unsupported'
}

/** Get language name for highlight.js from file extension */
export function getLangFromExt(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    js: 'javascript',
    ts: 'typescript',
    jsx: 'javascript',
    tsx: 'typescript',
    py: 'python',
    rb: 'ruby',
    rs: 'rust',
    go: 'go',
    java: 'java',
    c: 'c',
    cpp: 'cpp',
    h: 'c',
    cs: 'csharp',
    html: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    xml: 'xml',
    toml: 'ini',
    sql: 'sql',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    php: 'php',
    swift: 'swift',
    kt: 'kotlin',
    scala: 'scala',
    r: 'r',
    lua: 'lua',
    vue: 'html',
    svelte: 'html',
    dockerfile: 'dockerfile',
    makefile: 'makefile',
    ini: 'ini',
    env: 'bash',
    bat: 'batch',
    cmd: 'batch',
    ps1: 'powershell',
    dart: 'dart',
    ex: 'elixir',
    exs: 'elixir',
    clj: 'clojure',
    hs: 'haskell',
    nim: 'nim',
    zig: 'zig',
    wasm: 'wasm',
    proto: 'protobuf',
    graphql: 'graphql',
    tf: 'hcl',
    hcl: 'hcl',
    erl: 'erlang',
    ml: 'ocaml',
    mli: 'ocaml',
    f90: 'fortran',
    f95: 'fortran',
    tex: 'latex',
    latex: 'latex',
    vim: 'vim',
  }
  return map[ext] || ext
}

/** Auto-detect language from content (fallback when no filename) */
export function detectLangFromContent(content: string): string {
  const trimmed = content.trim()
  if (/^\s*[{[]/.test(trimmed) && /"\w+"/.test(trimmed)) return 'json'
  if (/^\s*<\?xml/.test(trimmed)) return 'xml'
  if (/^\s*<!DOCTYPE|<html/i.test(trimmed)) return 'html'
  if (/^\s*import\s/.test(trimmed) || /^\s*from\s+\w+\s+import/.test(trimmed)) return 'python'
  if (/^\s*(const|let|var|function|class|export|import)\s/.test(trimmed)) return 'javascript'
  if (/^\s*(def|class|import|from)\s/.test(trimmed)) return 'python'
  if (/^\s*(public|private|protected)\s/.test(trimmed)) return 'java'
  if (/^\s*#include/.test(trimmed)) return 'c'
  if (/^\s*(fn|let|mut|use|pub)\s/.test(trimmed)) return 'rust'
  if (/^\s*(func|package|import)\s/.test(trimmed)) return 'go'
  return 'plaintext'
}

/** Extract headings from markdown for TOC — skips code blocks */
export interface TocItem {
  id: string
  text: string
  depth: number
}
export function extractToc(markdown: string): TocItem[] {
  const items: TocItem[] = []
  // 先归一换行：JS 正则里 `.` 不匹配 \r 且 `$` 不匹配 \r 之前，
  // Windows CRLF 文档按 \n 切行后每行尾残留 \r 会让标题匹配全部落空（目录恒为空）
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let inCodeBlock = false
  const seenIds = new Set<string>()
  for (const line of lines) {
    // Track fenced code blocks (``` or ~~~)
    if (/^```/.test(line) || /^~~~/.test(line)) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) continue
    // Skip indented lines (likely code)
    if (/^\s{4,}/.test(line)) continue
    const match = line.match(/^(#{1,6})\s+(.+)$/)
    if (match) {
      const depth = match[1].length
      const text = match[2].replace(/[*_`]/g, '')
      let id = text
        .toLowerCase()
        .replace(/[^\w\u4e00-\u9fff]+/g, '-')
        .replace(/^-|-$/g, '')
      if (seenIds.has(id)) {
        let n = 1
        while (seenIds.has(`${id}-${n}`)) n++
        id = `${id}-${n}`
      }
      seenIds.add(id)
      items.push({ id, text, depth })
    }
  }
  return items
}

/**
 * Extract TOC from HTML (e.g. mammoth output for .docx) — picks <h1>–<h6> with
 * existing id or auto-generated id from text content. Used to give docx/word
 * previews the same left-side TOC that markdown previews already have.
 */
export function extractHtmlToc(html: string): TocItem[] {
  if (!html) return []
  const items: TocItem[] = []
  // Match each heading with optional existing id="..." attribute
  const headingRegex = /<h([1-6])(?:\s+id="([^"]*)")?[^>]*>([\s\S]*?)<\/h\1>/gi
  const seenIds = new Set<string>()
  let m: RegExpExecArray | null
  while ((m = headingRegex.exec(html)) !== null) {
    const depth = parseInt(m[1], 10)
    const explicitId = m[2] || ''
    // Strip nested tags from heading text
    const rawText = String(m[3])
      .replace(/<[^>]+>/g, '')
      .trim()
    if (!rawText) continue
    let id = explicitId
    if (!id) {
      id = rawText
        .toLowerCase()
        .replace(/[^\w\u4e00-\u9fff]+/g, '-')
        .replace(/^-|-$/g, '')
    }
    // Ensure unique ids — duplicate (rare) suffixed -1, -2
    let uniqueId = id
    let n = 1
    while (seenIds.has(uniqueId)) uniqueId = `${id}-${n++}`
    seenIds.add(uniqueId)
    items.push({ id: uniqueId, text: rawText, depth })
  }
  return items
}

/**
 * Inject id="..." attributes into heading tags so the extracted TOC can
 * anchor-jump to them. Uses the SAME id generator as extractHtmlToc, so the
 * TOC item id always matches an element id in the rendered HTML.
 * Existing ids are preserved and deduplicated.
 */
export function ensureHeadingIds(html: string): string {
  if (!html) return html
  const seenIds = new Set<string>()
  return html.replace(/<h([1-6])(\b[^>]*)>([\s\S]*?)<\/h\1>/gi, (_full, depth, attrs, inner) => {
    // Already has an id — keep it (and register for dedup)
    const existing = attrs.match(/\bid="([^"]*)"/i)
    if (existing && existing[1]) {
      seenIds.add(existing[1])
      return _full
    }
    // Generate id from the heading text (strip any nested tags)
    const text = String(inner)
      .replace(/<[^>]+>/g, '')
      .trim()
    let id = text
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fff]+/g, '-')
      .replace(/^-|-$/g, '')
    if (!id) id = `heading-${Math.random().toString(36).slice(2, 6)}`
    // Dedup: append -1, -2...
    let uniqueId = id
    let n = 1
    while (seenIds.has(uniqueId)) uniqueId = `${id}-${n++}`
    seenIds.add(uniqueId)
    return `<h${depth} id="${uniqueId}"${attrs}>${inner}</h${depth}>`
  })
}

/**
 * 从一张 .pptx slide XML（JSZip 解出的原始字节按文本读入）里提取可展示文本行。
 *
 * PPTX 的文本在 `<a:t>` 节点里，这里不引 XML parser（不新增依赖），但正则必须
 * 保证「文件里直接写的原始标签」不会被当成数据带出去：
 *   1. 捕获组 `[^<]*` → 正文里不允许出现裸 `<`（真 PPTX 里 `<` 只能以 `&lt;` 实体存在）；
 *   2. 再对整段匹配做 `<[^>]+>` 去标签 → 匹配里残留的 `<` 只可能来自标签本身，一起删掉。
 * 也就是说：恶意 pptx 想塞 `<img onerror=...>`，要么匹配失败（丢掉），要么必须自己
 * 写成 `&lt;img ...&gt;` —— 那样解出来就是**纯文本**，只能由按文本插值的渲染吃。
 *
 * ⚠ 返回值是「文本」不是「HTML」：调用方必须用 {{ }} / v-text 渲染（PptxPreview 如此），
 *   绝不允许拼成 HTML 交给 v-html；这条契约由 __tests__/vhtml-invariants.test.ts 钉住。
 * 实体（&lt; / &#60; 等）在此解回字符：改纯文本渲染后 Vue 插值会再转义一次，
 * 与改动前「innerHTML 自己解实体」的显示结果保持一致（不解就会显示成字面 &lt;）。
 */
export function pptxSlideTextLines(xml: string): string[] {
  if (!xml) return []
  const textMatches = xml.match(/<a:t[^>]*>([^<]*)<\/a:t>/g) || []
  return textMatches.map((m) => decodeXmlText(m.replace(/<[^>]+>/g, '').trim())).filter(Boolean)
}

const XML_NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** 解 XML 文本里的命名/数字实体；解不出的一律原样保留（不做二次解码） */
function decodeXmlText(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (full, dec, hex, name) => {
    if (dec !== undefined) {
      const cp = Number(dec)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    if (hex !== undefined) {
      const cp = parseInt(hex, 16)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    const mapped = XML_NAMED_ENTITIES[String(name)]
    return mapped === undefined ? full : mapped
  })
}

/** Render code with highlight.js */
export function renderCode(content: string, filename?: string): string {
  const lang = filename ? getLangFromExt(filename) : detectLangFromContent(content)
  try {
    if (lang && lang !== 'plaintext' && hljs.getLanguage(lang)) {
      return hljs.highlight(content, { language: lang }).value
    }
    return hljs.highlightAuto(content).value
  } catch {
    return content.replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
}
