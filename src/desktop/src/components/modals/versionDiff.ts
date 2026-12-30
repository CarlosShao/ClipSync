// 版本对比纯函数：当前 package.json 未安装 jsdiff 且工单禁改依赖，在此实现轻量行级 LCS diff。
export const MAX_DIFF_CHARS = 200_000

export interface DiffLine {
  type: 'added' | 'removed' | 'same'
  text: string
  oldNo?: number
  newNo?: number
}

export interface SplitDiffRow {
  left: DiffLine | null
  right: DiffLine | null
}

export interface DiffResult {
  lines: DiffLine[]
  truncated: boolean
  added: number
  removed: number
}

export function clampDiffText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_DIFF_CHARS) return { text, truncated: false }
  return { text: text.slice(0, MAX_DIFF_CHARS), truncated: true }
}

function lcsOps(a: string[], b: string[]): Array<'same' | 'added' | 'removed'> {
  // 矩阵规模保护：超大行数退化为块级替换，避免 O(n*m) 内存过大
  if (a.length * b.length > 2_000_000) {
    return [...a.map(() => 'removed' as const), ...b.map(() => 'added' as const)]
  }
  const cols = b.length + 1
  const dp = new Uint32Array((a.length + 1) * cols)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i * cols + j] =
        a[i] === b[j] ? dp[(i + 1) * cols + j + 1] + 1 : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1])
    }
  }
  const out: Array<'same' | 'added' | 'removed'> = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push('same')
      i++
      j++
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      out.push('removed')
      i++
    } else {
      out.push('added')
      j++
    }
  }
  while (i++ < a.length) out.push('removed')
  while (j++ < b.length) out.push('added')
  return out
}

export function computeLineDiff(baseText: string, targetText: string): DiffResult {
  const base = clampDiffText(baseText)
  const target = clampDiffText(targetText)
  const a = base.text.replace(/\r\n/g, '\n').split('\n')
  const b = target.text.replace(/\r\n/g, '\n').split('\n')

  // 先剥离公共前后缀，只把中间变更区送 LCS，长文本性能高很多
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const middleOps = lcsOps(a.slice(start, endA), b.slice(start, endB))
  const lines: DiffLine[] = []
  let ai = 0
  let bi = 0
  let added = 0
  let removed = 0

  const consume = (type: 'added' | 'removed' | 'same') => {
    if (type === 'same') {
      ai++
      bi++
      lines.push({ type: 'same', text: a[ai - 1], oldNo: ai, newNo: bi })
    } else if (type === 'removed') {
      ai++
      removed++
      lines.push({ type: 'removed', text: a[ai - 1], oldNo: ai })
    } else {
      bi++
      added++
      lines.push({ type: 'added', text: b[bi - 1], newNo: bi })
    }
  }
  for (let k = 0; k < start; k++) consume('same')
  for (const op of middleOps) consume(op)
  while (ai < endA || bi < endB) consume('same')

  return { lines, truncated: base.truncated || target.truncated, added, removed }
}

export function toSplitRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.type === 'same') {
      rows.push({ left: l, right: l })
      continue
    }
    const removed: DiffLine[] = []
    const added: DiffLine[] = []
    while (i < lines.length && lines[i].type !== 'same') {
      if (lines[i].type === 'removed') removed.push(lines[i])
      else added.push(lines[i])
      i++
    }
    i--
    const max = Math.max(removed.length, added.length)
    for (let k = 0; k < max; k++) rows.push({ left: removed[k] || null, right: added[k] || null })
  }
  return rows
}
