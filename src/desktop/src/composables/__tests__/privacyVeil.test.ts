// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { usePrivacyVeil, resetPrivacyVeil } from '../usePrivacyVeil'

function mountHost() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  let api!: ReturnType<typeof usePrivacyVeil>
  const Comp = defineComponent({
    setup() {
      api = usePrivacyVeil()
      return () => h('button', { class: 'tb-veil' })
    },
  })
  const app = createApp(Comp)
  app.mount(host)
  return {
    api,
    unmount: () => {
      app.unmount()
      host.remove()
    },
  }
}

describe('usePrivacyVeil', () => {
  afterEach(() => {
    resetPrivacyVeil()
  })

  it('toggle/setVeil 同步 html.privacy-veil，且永不写持久化存储', () => {
    localStorage.clear()
    sessionStorage.clear()
    const h = mountHost()
    expect(h.api.veilOn.value).toBe(false)
    h.api.toggleVeil()
    expect(h.api.veilOn.value).toBe(true)
    expect(document.documentElement.classList.contains('privacy-veil')).toBe(true)
    h.api.setVeil(false)
    expect(document.documentElement.classList.contains('privacy-veil')).toBe(false)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    h.unmount()
    expect(document.documentElement.classList.contains('privacy-veil')).toBe(false)
  })

  it('Ctrl+Alt+H 全局快捷键切换面纱并 preventDefault（重复挂载只绑一次监听）', () => {
    const h1 = mountHost()
    const h2 = mountHost()
    const ev = new KeyboardEvent('keydown', { key: 'H', ctrlKey: true, altKey: true, cancelable: true, bubbles: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(h1.api.veilOn.value).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, altKey: true, bubbles: true }))
    expect(h2.api.veilOn.value).toBe(false)

    // 普通 Ctrl+H（无 Alt）不触发
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }))
    expect(h1.api.veilOn.value).toBe(false)

    h1.unmount()
    h2.unmount()
    expect(document.documentElement.classList.contains('privacy-veil')).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, altKey: true, bubbles: true }))
    expect(document.documentElement.classList.contains('privacy-veil')).toBe(false)
  })
})
