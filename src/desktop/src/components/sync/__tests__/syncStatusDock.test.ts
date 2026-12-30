// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive, ref, h } from 'vue'

const mocks = vi.hoisted(() => ({
  getQueueSize: vi.fn(() => 3),
  flushQueue: vi.fn(async () => 3),
  events: null as unknown,
}))

vi.mock('@/utils/offlineQueue', () => ({
  getQueueSize: mocks.getQueueSize,
  flushQueue: mocks.flushQueue,
}))
vi.mock('@/composables/useSyncLog', () => ({
  useSyncLog: () => ({ events: mocks.events }),
}))
vi.mock('@/components/fx/StatusMark.vue', () => ({
  default: { props: ['status'], template: '<span class="status-mark-stub" :data-status="status" />' },
}))

import SyncStatusDock from '../SyncStatusDock.vue'
import { useI18n } from '@/composables/useI18n'

let cleanup: (() => void) | null = null

beforeEach(() => {
  useI18n().setLang('zh')
  mocks.events = ref([{ dir: 'down', kind: '文本', size: '12 B', source: '手机', ts: Date.now() }])
  mocks.getQueueSize.mockReturnValue(3)
  mocks.flushQueue.mockResolvedValue(3)
})

afterEach(() => {
  cleanup?.()
  cleanup = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function mountDock(props: { wsConnected: boolean; wsRegistered: boolean }) {
  const state = reactiveProps(props)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(SyncStatusDock, state) })
  app.mount(host)
  cleanup = () => app.unmount()
  return { host, state }
}

function reactiveProps(p: Record<string, unknown>) {
  return reactive(p)
}

describe('SyncStatusDock', () => {
  it('展示真实 WS 状态与离线队列，点击展开卡片并支持立即同步', async () => {
    const { host } = mountDock({ wsConnected: false, wsRegistered: false })
    await nextTick()
    const pill = host.querySelector('.sync-dock-pill') as HTMLButtonElement
    expect(pill.textContent).toContain('重连中')
    expect(host.querySelector('.status-mark-stub')?.getAttribute('data-status')).toBe('running')

    pill.click()
    await nextTick()
    expect(host.querySelector('.sync-dock-card')?.textContent).toContain('离线队列：3 条待同步')
    expect(host.querySelector('.sync-dock-logs li')).not.toBeNull()

    const btn = host.querySelector('.sync-dock-btn') as HTMLButtonElement
    btn.click()
    await vi.waitFor(() => expect(mocks.flushQueue).toHaveBeenCalledTimes(1))
  })

  it('存储入口写入 SPEC §9.2 sessionStorage 并派发契约事件', async () => {
    const received = vi.fn()
    window.addEventListener('clipsync:open-settings-section', received)
    sessionStorage.clear()
    const { host } = mountDock({ wsConnected: true, wsRegistered: true })
    await nextTick()
    ;(host.querySelector('.sync-dock-pill') as HTMLButtonElement).click()
    await nextTick()
    ;(host.querySelector('.sync-dock-link') as HTMLButtonElement).click()

    expect(JSON.parse(sessionStorage.getItem('clipsync-pending-settings-section') || '{}')).toEqual({
      section: 'data',
    })
    expect(received).toHaveBeenCalledTimes(1)
    window.removeEventListener('clipsync:open-settings-section', received)
  })
})
