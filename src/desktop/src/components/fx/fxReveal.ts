/**
 * v-fx-reveal —— 列表条目的轻量入场（安全版）。
 *
 * 来源思路：vue-bits Components/AnimatedList 的一次性入场。
 * 2026-12-30 黑屏复盘修复：
 *   原实现先 `animate(HIDDEN opacity:0)` 再用 IntersectionObserver 延迟 0.4s 播 SHOWN，
 *   且离场时反复压暗为 DIMMED(opacity 0.5)、挂载大量 will-change 图层。
 *   在 Tauri WebView2 长列表（数百行挂载/切页保活切换）下，动画未启动/被打断或合成层过多会导致
 *   行永久停在 opacity:0、甚至整片合成层白屏。
 *
 * 现在的安全约束：
 *   1) 只对当前 DOM 顺序前 12 个行播一次 260ms 的「 opacity 0.25→1 + 轻微上移 4px 」，纯 CSS 动画，播完归位；
 *   2) 绝不把元素初始置为 opacity:0（inline style 永不写 opacity），绝不写 will-change；
 *   3) 不做离场压暗、不挂 IntersectionObserver，切走/滚出再回来永远保持完全可见；
 *   4) reduced-motion 直接不挂动画 class。
 */
import type { Directive } from 'vue'
import { useReducedMotion } from './useReducedMotion'

interface RevealEl extends HTMLElement {
  __fxRevealTimer?: ReturnType<typeof setTimeout>
}

let cssInjected = false
function ensureCss() {
  if (cssInjected || typeof document === 'undefined') return
  cssInjected = true
  const style = document.createElement('style')
  style.id = 'fx-reveal-safe-style'
  style.textContent = `
@keyframes fx-safe-reveal {
  from { opacity: 0.25; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}
.fx-safe-reveal {
  animation: fx-safe-reveal 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
html.reduce-motion .fx-safe-reveal { animation: none !important; }
@media (prefers-reduced-motion: reduce) {
  .fx-safe-reveal { animation: none !important; }
}
`
  document.head.appendChild(style)
}

export const vFxReveal: Directive<RevealEl, unknown> = {
  mounted(el) {
    const reduced = useReducedMotion()
    if (reduced.value) return
    ensureCss()
    const siblings = el.parentElement ? Array.from(el.parentElement.children) : []
    const order = siblings.indexOf(el)
    // 只对首屏可见前 12 行做一次轻入场，长列表/翻页追加不重复叠加合成动画
    if (order < 0 || order >= 12) return
    el.classList.add('fx-safe-reveal')
    el.__fxRevealTimer = setTimeout(() => {
      el.classList.remove('fx-safe-reveal')
      el.__fxRevealTimer = undefined
    }, 300)
  },
  unmounted(el) {
    if (el.__fxRevealTimer) clearTimeout(el.__fxRevealTimer)
    el.classList.remove('fx-safe-reveal')
    delete el.__fxRevealTimer
  },
}
