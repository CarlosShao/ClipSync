export interface RgbColor {
  r: number
  g: number
  b: number
}

export type ColorFormat = 'hex' | 'rgb' | 'hsl'

const clampByte = (n: number) => Math.min(255, Math.max(0, Math.round(n)))

/** 解析 #RGB / #RRGGBB / rgb(r,g,b) / hsl(h,s%,l%)，非法输入返回 null */
export function parseColor(input: string): RgbColor | null {
  if (typeof input !== 'string') return null
  const s = input.trim()
  if (!s || s.length > 64) return null

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (hexMatch) {
    let hex = hexMatch[1]
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    }
  }

  const rgbMatch = /^rgb\(\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*\)$/i.exec(s)
  if (rgbMatch) {
    const nums = rgbMatch.slice(1, 4).map((part) => {
      if (part.includes('%') || !/^-?\d+(\.\d+)?$/.test(part)) return NaN
      return Number(part)
    })
    if (nums.some((n) => !Number.isFinite(n))) return null
    return { r: clampByte(nums[0]), g: clampByte(nums[1]), b: clampByte(nums[2]) }
  }

  const hslMatch = /^hsl\(\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*\)$/i.exec(s)
  if (hslMatch) {
    const rawH = hslMatch[1]
    const rawS = hslMatch[2]
    const rawL = hslMatch[3]
    if (!/^-?\d+(\.\d+)?$/.test(rawH) || !/^-?\d+(\.\d+)?%$/.test(rawS) || !/^-?\d+(\.\d+)?%$/.test(rawL)) {
      return null
    }
    const h = ((Number(rawH) % 360) + 360) % 360
    const sPct = Math.min(100, Math.max(0, Number(rawS.slice(0, -1))))
    const lPct = Math.min(100, Math.max(0, Number(rawL.slice(0, -1))))
    return hslToRgb(h, sPct, lPct)
  }

  return null
}

function hslToRgb(h: number, sPct: number, lPct: number): RgbColor {
  const s = sPct / 100
  const l = lPct / 100
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = h / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  const m = l - c / 2
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (hp < 1) [r1, g1, b1] = [c, x, 0]
  else if (hp < 2) [r1, g1, b1] = [x, c, 0]
  else if (hp < 3) [r1, g1, b1] = [0, c, x]
  else if (hp < 4) [r1, g1, b1] = [0, x, c]
  else if (hp < 5) [r1, g1, b1] = [x, 0, c]
  else [r1, g1, b1] = [c, 0, x]
  return { r: clampByte((r1 + m) * 255), g: clampByte((g1 + m) * 255), b: clampByte((b1 + m) * 255) }
}

export function rgbToHsl(rgb: RgbColor): { h: number; s: number; l: number } {
  const r = rgb.r / 255
  const g = rgb.g / 255
  const b = rgb.b / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l: Math.round(l * 100) }
  const s = d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  h = Math.round(h * 60)
  if (h < 0) h += 360
  return { h, s: Math.round(s * 100), l: Math.round(l * 100) }
}

export function formatColor(rgb: RgbColor, format: ColorFormat): string {
  const r = clampByte(rgb.r)
  const g = clampByte(rgb.g)
  const b = clampByte(rgb.b)
  if (format === 'hex') {
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
  }
  if (format === 'rgb') return `rgb(${r}, ${g}, ${b})`
  const { h, s, l } = rgbToHsl({ r, g, b })
  return `hsl(${h}, ${s}%, ${l}%)`
}

/** WCAG 相对亮度（0–1） */
export function luminance(rgb: RgbColor): number {
  const channel = (v: number) => {
    const c = clampByte(v) / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/** 相对亮度 > 0.45 配深色字，否则配白字 */
export function contrastTextColor(rgb: RgbColor, dark = '#16181d', light = '#ffffff'): string {
  return luminance(rgb) > 0.45 ? dark : light
}
