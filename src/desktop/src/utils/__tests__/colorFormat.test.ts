import { describe, expect, it } from 'vitest'
import { contrastTextColor, formatColor, luminance, parseColor } from '../colorFormat'

describe('colorFormat', () => {
  it('解析 #RGB 与 #RRGGBB（大小写不敏感）', () => {
    expect(parseColor('#f0a')).toEqual({ r: 255, g: 0, b: 170 })
    expect(parseColor(' #1A2B3C ')).toEqual({ r: 26, g: 43, b: 60 })
  })

  it('解析 rgb() 并对 0-255 clamp，拒绝百分比', () => {
    expect(parseColor('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30 })
    expect(parseColor('rgb(300, -5, 12.6)')).toEqual({ r: 255, g: 0, b: 13 })
    expect(parseColor('rgb(100%, 0%, 0%)')).toBeNull()
  })

  it('解析 hsl() 转 RGB（含角度环绕与饱和度边界）', () => {
    expect(parseColor('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0 })
    expect(parseColor('hsl(120, 100%, 50%)')).toEqual({ r: 0, g: 255, b: 0 })
    expect(parseColor('hsl(480, 100%, 50%)')).toEqual({ r: 0, g: 255, b: 0 })
    expect(parseColor('hsl(0, 0%, 100%)')).toEqual({ r: 255, g: 255, b: 255 })
  })

  it('非法颜色返回 null', () => {
    for (const bad of ['', 'red', '#12', '#gggggg', 'rgb(1,2)', 'hsl(0, 50, 50%)', 'rgba(0,0,0,0.5)']) {
      expect(parseColor(bad)).toBeNull()
    }
  })

  it('formatColor 输出 hex / rgb / hsl', () => {
    const c = { r: 255, g: 0, b: 0 }
    expect(formatColor(c, 'hex')).toBe('#ff0000')
    expect(formatColor(c, 'rgb')).toBe('rgb(255, 0, 0)')
    expect(formatColor(c, 'hsl')).toBe('hsl(0, 100%, 50%)')
    expect(formatColor(parseColor('rgb(10,20,30)')!, 'rgb')).toBe('rgb(10, 20, 30)')
  })

  it('luminance 与对比文字色按 WCAG >0.45 分界', () => {
    expect(luminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 5)
    expect(luminance({ r: 0, g: 0, b: 0 })).toBe(0)
    expect(contrastTextColor({ r: 255, g: 255, b: 255 })).toBe('#16181d')
    expect(contrastTextColor({ r: 255, g: 255, b: 0 })).toBe('#16181d')
    expect(contrastTextColor({ r: 0, g: 0, b: 0 })).toBe('#ffffff')
    expect(contrastTextColor({ r: 30, g: 60, b: 120 })).toBe('#ffffff')
  })
})
