import { describe, expect, it } from 'vitest'
import { computeLineDiff, toSplitRows, clampDiffText, MAX_DIFF_CHARS } from '../versionDiff'

describe('versionDiff 纯计算', () => {
  it('正确标出新增与删除行并保留公共行号', () => {
    const res = computeLineDiff('a\nb\nc', 'a\nB2\nc\nd')
    expect(res.added).toBe(2)
    expect(res.removed).toBe(1)
    const removed = res.lines.filter((l) => l.type === 'removed').map((l) => l.text)
    const added = res.lines.filter((l) => l.type === 'added').map((l) => l.text)
    expect(removed).toEqual(['b'])
    expect(added).toEqual(['B2', 'd'])
  })

  it('双栏对齐按连续增删块配对，输出纯文本字段', () => {
    const res = computeLineDiff('one\ntwo', 'one\nTWO\nthree')
    const rows = toSplitRows(res.lines)
    expect(rows[0].left?.text).toBe('one')
    expect(rows[1].left?.text).toBe('two')
    expect(rows[1].right?.text).toBe('TWO')
    expect(rows[2].right?.text).toBe('three')
  })

  it('超长文本截断到上限并标记 truncated', () => {
    const long = 'x'.repeat(MAX_DIFF_CHARS + 50)
    const c = clampDiffText(long)
    expect(c.truncated).toBe(true)
    expect(c.text.length).toBe(MAX_DIFF_CHARS)
    const res = computeLineDiff(long, 'ok')
    expect(res.truncated).toBe(true)
  })
})
