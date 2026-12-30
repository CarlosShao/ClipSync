// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useConfigStore } from '@/stores/configStore'

const AS = globalThis.AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }
if (typeof AS?.timeout !== 'function') AS.timeout = () => new AbortController().signal

describe('api/client GET 单飞与 AbortController 信号合并', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    const cfg = useConfigStore()
    cfg.config.token = 'tok-A'
    cfg.config.server_url = 'http://localhost:3000'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('未传 signal 的相同 GET 在途只发一次 fetch，不同 token 不共享', async () => {
    const resolvers: Array<(r: Response) => void> = []
    const fetchSpy = vi.fn((url: string) => {
      if (String(url).includes('/api/csrf-token')) {
        return Promise.resolve(new Response(JSON.stringify({ csrfToken: 'c1' }), { status: 200 }))
      }
      return new Promise<Response>((resolve) => resolvers.push(resolve))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const { api } = await import('@/api/client')
    const p1 = api('GET', '/api/clipboard?page=1')
    const p2 = api('GET', '/api/clipboard?page=1')
    await new Promise((r) => setTimeout(r, 30))
    expect(resolvers.length).toBe(1)
    resolvers[0](new Response(JSON.stringify({ ok: 1 }), { status: 200 }))
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.data).toEqual({ ok: 1 })
    expect(r2.data).toEqual({ ok: 1 })

    // token 不同 → key 不同 → 不共享
    const cfg = useConfigStore()
    const pa = api('GET', '/api/devices')
    await new Promise((r) => setTimeout(r, 20))
    cfg.config.token = 'tok-B'
    const pb = api('GET', '/api/devices')
    await new Promise((r) => setTimeout(r, 30))
    const deviceCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/devices'))
    expect(deviceCalls.length).toBe(2)
    while (resolvers.length) resolvers.shift()!(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    await Promise.all([pa, pb])
  })

  it('传 opts.signal 的 GET 不合并单飞，外部 abort 只取消对应请求并返回 aborted:true', async () => {
    const seenSignals: Array<AbortSignal | undefined> = []
    const fetchSpy = vi.fn((url: string, init?: RequestInit) => {
      if (String(url).includes('/api/csrf-token')) {
        return Promise.resolve(new Response(JSON.stringify({ csrfToken: 'c1' }), { status: 200 }))
      }
      seenSignals.push(init?.signal ?? undefined)
      return new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          return
        }
        sig?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        })
      })
    })
    vi.stubGlobal('fetch', fetchSpy)
    const { api } = await import('@/api/client')
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = api('GET', '/api/clipboard?page=1', undefined, { signal: c1.signal })
    const p2 = api('GET', '/api/clipboard?page=1', undefined, { signal: c2.signal })
    await new Promise((r) => setTimeout(r, 30))
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/clipboard'))).toHaveLength(2)
    expect(seenSignals.length).toBe(2)
    expect(seenSignals[0]).not.toBe(c1.signal)
    c1.abort()
    const r1 = await p1
    expect(r1.aborted).toBe(true)
    expect(c2.signal.aborted).toBe(false)
    c2.abort()
    const r2 = await p2
    expect(r2.aborted).toBe(true)
  })
})
