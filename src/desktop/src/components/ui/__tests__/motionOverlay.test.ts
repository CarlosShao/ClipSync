// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => {
  if (typeof window !== 'undefined' && !window.matchMedia) {
    ;(window as any).matchMedia = (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })
  }
})

import { createApp, h, nextTick, reactive, type Component } from 'vue'
import MotionOverlay from '@/components/ui/MotionOverlay.vue'
import ModalDialog from '@/components/ui/ModalDialog.vue'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn())
  document.body.innerHTML = ''
})

function mountComp(comp: Component, props: Record<string, unknown>, slots?: Record<string, any>) {
  const reactiveProps = reactive(props)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () =>
      h(
        comp,
        reactiveProps,
        slots || { default: () => h('button', { class: 'inner-btn' }, '内容') },
      ),
  })
  app.mount(host)
  cleanups.push(() => app.unmount())
  return { reactiveProps, host }
}

describe('MotionOverlay / ModalDialog / ConfirmDialog', () => {
  it('open=false 不渲染面板，切 true 渲染 role=dialog，Esc 触发 close', async () => {
    const onClose = vi.fn()
    const { reactiveProps } = mountComp(MotionOverlay, { open: false, ariaLabel: 'demo', onClose })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    reactiveProps.open = true
    await nextTick()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-label')).toBe('demo')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('关闭后焦点在退场完成后归还触发元素', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const { reactiveProps } = mountComp(MotionOverlay, { open: false })
    reactiveProps.open = true
    await nextTick()
    await nextTick()
    expect(document.activeElement?.classList.contains('inner-btn')).toBe(true)

    reactiveProps.open = false
    // Vue Transition 在 jsdom 无 CSS 时长时于下一 rAF 完成退场，等待数帧确保 after-leave 已跑
    await new Promise((r) => setTimeout(r, 120))
    expect(document.querySelector('.motion-overlay')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('ModalDialog 关闭按钮触发 close 且标题 id 唯一', async () => {
    const onClose = vi.fn()
    mountComp(
      ModalDialog,
      { open: true, title: '标题', onClose },
      {
        default: () => h('p', '正文'),
      },
    )
    await nextTick()
    const title = document.querySelector('.modal-title-text')
    expect(title?.id).toMatch(/^modal-title-/)
    const closeBtn = document.querySelector('.modal-panel .btn-icon') as HTMLButtonElement | null
    closeBtn?.click()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ConfirmDialog 保留 confirm/cancel 与 update:open 事件，Esc 触发取消且不误伤下层', async () => {
    const lowerClose = vi.fn()
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const onUpdateOpen = vi.fn()
    mountComp(MotionOverlay, { open: true, onClose: lowerClose })
    await nextTick()
    mountComp(ConfirmDialog, {
      open: true,
      title: '确认删除？',
      message: '不可撤销',
      confirmText: '删除',
      cancelText: '保留',
      'onUpdate:open': onUpdateOpen,
      onConfirm,
      onCancel,
    })
    await nextTick()
    const buttons = Array.from(document.querySelectorAll('.confirm-dialog button')) as HTMLButtonElement[]
    expect(buttons.map((b) => b.textContent)).toEqual(['保留', '删除'])
    buttons[1].click()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onUpdateOpen).toHaveBeenCalledWith(false)

    onConfirm.mockClear()
    onUpdateOpen.mockClear()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onUpdateOpen).toHaveBeenCalledWith(false)
    expect(lowerClose).not.toHaveBeenCalled()
  })
})
