/** Aurora 颜色解析纯工具：把 hex / rgb() / 颜色关键字安全转成 ogl uniform 需要的 [r,g,b]（0..1） */

const NAMED: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  blue: '#3a6be0',
  violet: '#7c6fe8',
  cyan: '#38bdf8',
  navy: '#0f172a',
}

export function parseColorStop(input: string): [number, number, number] {
  const raw = (input || '').trim().toLowerCase()
  const hexCandidate = NAMED[raw] || raw
  if (/^#[0-9a-f]{3}$/.test(hexCandidate)) {
    const r = parseInt(hexCandidate[1] + hexCandidate[1], 16) / 255
    const g = parseInt(hexCandidate[2] + hexCandidate[2], 16) / 255
    const b = parseInt(hexCandidate[3] + hexCandidate[3], 16) / 255
    return [r, g, b]
  }
  if (/^#[0-9a-f]{6}$/.test(hexCandidate)) {
    const n = parseInt(hexCandidate.slice(1), 16)
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
  }
  const rgbMatch = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (rgbMatch) {
    return [Math.min(1, Number(rgbMatch[1]) / 255), Math.min(1, Number(rgbMatch[2]) / 255), Math.min(1, Number(rgbMatch[3]) / 255)]
  }
  // 兜底返回品牌蓝，避免坏颜色让 shader 变黑
  return [0x3a / 255, 0x6b / 255, 0xe0 / 255]
}

export function toCssRgb(stop: string): string {
  const [r, g, b] = parseColorStop(stop).map((v) => Math.round(v * 255))
  return `rgb(${r}, ${g}, ${b})`
}
