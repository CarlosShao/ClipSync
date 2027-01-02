// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiResponse } from '@/api/client'

vi.hoisted(() => {
  const AS = globalThis.AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }
  if (typeof AS?.timeout !== 'function') {
    AS.timeout = () => new AbortController().signal
  }
})

const apiMock = vi.fn()
const apiBlobMock = vi.fn()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  apiBlob: (...args: unknown[]) => apiBlobMock(...args),
}))

vi.mock('@/services/cache/clipboardDb', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/services/cache/clipboardDb')>()
  return {
    ...orig,
    dbPut: vi.fn(orig.dbPut),
  }
})

import * as dbMod from '@/services/cache/clipboardDb'
import { cacheContent, getCachedContent, getCachedContentAsync, clearContentCache } from '../clipboardCache'
import {
  loadClipboardItems,
  applyRealtimeMessage,
  loadImagesFromQueue,
} from '../clipboardLoad'
import {
  items,
  totalItems,
  mainTotalItems,
  loading,
  isRevalidating,
  loadError,
  currentView,
  clipViewSeg,
  activeFilter,
  filteredItems,
  resetClipboardState,
  type ClipItem,
} from '../clipboardState'

function serverRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    contentType: 'text',
    contentPreview: `preview-${id}`,
    contentSize: 20000,
    createdAt: new Date(1700000000000 + Number(id.replace(/\D/g, '') || 0)).toISOString(),
    ocrText: '',
    ...extra,
  }
}

function resp(itemsList: unknown[], total = itemsList.length, nextCursor: string | null = null): ApiResponse<any> {
  return { ok: true, status: 200, data: { items: itemsList, pagination: { total, nextCursor } } }
}

function makeLocalRow(id: string, selected = false): ClipItem {
  return { id, type: 'text', content: `body-${id}`, preview: `body-${id}`, timestamp: 1, selected }
}

describe('clipboardCache（内存 LRU + 敏感保护 + 全文不截断）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearContentCache()
    localStorage.clear()
  })

  it('正文 >5000 字不截断，同步读取走内存不重复读 localStorage', async () => {
    const full = '甲'.repeat(12000) + 'end'
    cacheContent('c-long', full, { version: 'v1' })
    const lsSpy = vi.spyOn(Storage.prototype, 'getItem')
    expect(getCachedContent('c-long')).toBe(full)
    expect(getCachedContent('c-long')).toBe(full)
    expect(lsSpy).not.toHaveBeenCalled()
    lsSpy.mockRestore()
  })

  it('sensitive / E2E 明文只进内存，绝不写 IndexedDB 持久层', async () => {
    const putSpy = dbMod.dbPut as unknown as ReturnType<typeof vi.fn>
    cacheContent('c-e2e', 'e2e-secret-plaintext', { metadata: { e2e: { v: 1 } } })
    cacheContent('c-sens', 'pw-protected-plaintext', { sensitive: true })
    cacheContent('c-normal', 'normal-public-text', { version: 'v9' })
    await new Promise((r) => setTimeout(r, 0))
    const kvContentPuts = putSpy.mock.calls.filter(([store, key]) => store === 'kv' && String(key).startsWith('content:'))
    const keys = kvContentPuts.map(([, key]) => key)
    expect(keys).toContain('content:c-normal')
    expect(keys).not.toContain('content:c-e2e')
    expect(keys).not.toContain('content:c-sens')
    expect(getCachedContent('c-e2e')).toBe('e2e-secret-plaintext')
  })

  it('getCachedContentAsync 带版本校验防旧缓存污染；clearContentCache 清空内存', async () => {
    cacheContent('c-ver', 'version-1-body', { version: '2026-01-01' })
    expect(await getCachedContentAsync('c-ver', '2026-01-01')).toBe('version-1-body')
    clearContentCache()
    expect(getCachedContent('c-ver')).toBe('')
  })
})

describe('loadClipboardItems SWR / 多页保留合并 / AbortController / 缩略图队列', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetClipboardState()
    loading.value = false
    isRevalidating.value = false
    loadError.value = null
    currentView.value = 'all'
    clipViewSeg.value = 'timeline'
    activeFilter.value = 'all'
    localStorage.clear()
    apiBlobMock.mockResolvedValue({ ok: true, blob: async () => new Blob(['img'], { type: 'image/webp' }) })
    URL.createObjectURL = vi.fn(() => `blob:mock-${Math.random().toString(36).slice(2)}`)
    URL.revokeObjectURL = vi.fn()
  })

  it('filteredItems 按类型严格过滤：文字筛选下不出现图片条目', () => {
    items.value = [
      { id: 'img-1', type: 'image', content: '', preview: '', timestamp: 3 },
      { id: 'txt-1', type: 'text', content: 'hello', preview: 'hello', timestamp: 2 },
      { id: 'link-1', type: 'link', content: 'https://a.test', preview: 'https://a.test', timestamp: 1 },
    ]
    activeFilter.value = 'text'
    expect(filteredItems.value.map((i) => i.id)).toEqual(['txt-1'])
    activeFilter.value = 'images'
    expect(filteredItems.value.map((i) => i.id)).toEqual(['img-1'])
    activeFilter.value = 'links'
    expect(filteredItems.value.map((i) => i.id)).toEqual(['link-1'])
    activeFilter.value = 'all'
    expect(filteredItems.value.map((i) => i.id)).toEqual(['img-1', 'txt-1', 'link-1'])
  })

  it('加载两页 100 条后手动 refresh 第一页：保留多页长度与勾选，更新首条内容', async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => serverRow(`it-${i + 1}`))
    const page2 = Array.from({ length: 50 }, (_, i) => serverRow(`it-${i + 51}`))
    apiMock.mockImplementation(async (_m: string, path: string) => {
      if (path.includes('page=2')) return resp(page2, 120)
      return resp(page1.map((r, idx) => (idx === 0 ? { ...r, contentPreview: 'UPDATED-HEAD' } : r)), 120)
    })

    expect(await loadClipboardItems({ page: 1, limit: 50 })).toBe(true)
    expect(items.value.length).toBe(50)
    expect(loading.value).toBe(false)
    expect(isRevalidating.value).toBe(false)

    expect(await loadClipboardItems({ page: 2, append: true, limit: 50 })).toBe(true)
    expect(items.value.length).toBe(100)
    items.value[0].selected = true
    items.value[75].selected = true

    expect(await loadClipboardItems({ page: 1, limit: 50 })).toBe(true)
    expect(items.value.length).toBe(100)
    expect(items.value[0].content).toBe('UPDATED-HEAD')
    expect(items.value[0].selected).toBe(true)
    expect(items.value[75].selected).toBe(true)
    expect(totalItems.value).toBe(120)
  })

  it('SWR 命中内存快照时立即展示并置 isRevalidating=true（无 loading 骨架），失败保留列表且 loadError 不置位', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => serverRow(`swr-${i}`))
    apiMock.mockResolvedValueOnce(resp(rows, 5))
    await loadClipboardItems({ page: 1, limit: 50 })
    // 换一个查询 key 使其先不命中，再切回同一 key 触发内存快照
    activeFilter.value = 'links'
    apiMock.mockImplementationOnce(() => new Promise(() => {})) // 永不返回，观察在途状态
    const pPending = loadClipboardItems({ page: 1, limit: 50 })
    // links 查询无快照 → loading=true；主动 abort 它
    activeFilter.value = 'all'
    apiMock.mockImplementationOnce(async () => {
      expect(isRevalidating.value).toBe(true)
      expect(loading.value).toBe(false)
      return { ok: false, status: 500, error: 'boom' }
    })
    const ok = await loadClipboardItems({ page: 1, limit: 50 })
    expect(ok).toBe(false)
    expect(items.value.length).toBeGreaterThan(0)
    expect(loadError.value).toBeNull()
    expect(isRevalidating.value).toBe(false)
    void pPending
  })

  it('非 append 新请求会 abort 上一次非 append controller，append 独立不受影响', async () => {
    const signals: Array<AbortSignal | undefined> = []
    apiMock.mockImplementation((_m: string, path: string, _b?: unknown, opts?: { signal?: AbortSignal }) => {
      signals.push(opts?.signal)
      if (path.includes('page=2')) {
        return new Promise((resolve) => setTimeout(() => resolve(resp([serverRow('app-1')], 100)), 30))
      }
      return new Promise((resolve) => {
        opts?.signal?.addEventListener('abort', () => resolve({ ok: false, status: 0, aborted: true }))
        setTimeout(() => resolve(resp([serverRow('p-1')], 100)), 25)
      })
    })
    const p1 = loadClipboardItems({ page: 1, limit: 50 })
    await new Promise((r) => setTimeout(r, 2))
    const pAppend = loadClipboardItems({ page: 2, append: true, limit: 50 })
    const p2 = loadClipboardItems({ page: 1, limit: 50 })
    await Promise.all([p1, pAppend, p2])
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBeFalsy()
    expect(isRevalidating.value).toBe(false)
  })

  it('行内图片缩略图只请求 /preview?w=128，绝不请求 /download 或 /content', async () => {
    const img: ClipItem = {
      id: 'img-uuid-1',
      type: 'image',
      content: '',
      preview: '',
      timestamp: Date.now(),
      contentVersion: 'v1',
    }
    items.value = [img]
    await loadImagesFromQueue([img])
    const urls = apiBlobMock.mock.calls.map(([, path]) => String(path))
    expect(urls).toContain('/api/media/img-uuid-1/preview?w=128')
    expect(urls.every((u) => !u.includes('/download'))).toBe(true)
    expect(apiMock.mock.calls.filter(([, p]) => String(p).includes('/api/clipboard/img-uuid-1'))).toHaveLength(0)
    expect(items.value[0]?.preview?.startsWith('blob:')).toBe(true)
  })
})

describe('applyRealtimeMessage WS 增量合并', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetClipboardState()
    localStorage.clear()
    apiMock.mockResolvedValue(resp([], 0))
  })

  it('100 条 + 勾选 2 条：new_clipboard 变 101 条置顶且保留勾选；delete 只扣一次总数；favorite 局部生效', () => {
    items.value = Array.from({ length: 100 }, (_, i) => makeLocalRow(`srv-${i}`))
    items.value[10].selected = true
    items.value[80].selected = true
    totalItems.value = 100
    mainTotalItems.value = 100

    const handled = applyRealtimeMessage({
      type: 'new_clipboard',
      item: serverRow('srv-new', { contentPreview: 'brand new', contentType: 'text' }),
    })
    expect(handled).toBe(true)
    expect(items.value.length).toBe(101)
    expect(items.value[0].id).toBe('srv-new')
    expect(items.value.find((i) => i.id === 'srv-10')?.selected).toBe(true)
    expect(items.value.find((i) => i.id === 'srv-80')?.selected).toBe(true)
    expect(totalItems.value).toBe(101)

    // 收藏变更局部生效
    expect(applyRealtimeMessage({ type: 'clipboard_favorite', itemId: 'srv-10', isFavorite: true })).toBe(true)
    expect(items.value.find((i) => i.id === 'srv-10')?.isFavorite).toBe(true)
    expect(items.value.find((i) => i.id === 'srv-10')?.selected).toBe(true)

    // 删除扣一次总数，重复消息不重复扣
    expect(applyRealtimeMessage({ type: 'clipboard_deleted', itemId: 'srv-10' })).toBe(true)
    expect(items.value.length).toBe(100)
    expect(totalItems.value).toBe(100)
    expect(applyRealtimeMessage({ type: 'clipboard_deleted', itemId: 'srv-10' })).toBe(true)
    expect(totalItems.value).toBe(100)

    // 不支持的类型返回 false
    expect(applyRealtimeMessage({ type: 'feature_flags.updated' })).toBe(false)
  })

  it('clipboard_updated 只带 id 时静默拉详情 patch，绝不触发整表 refresh', async () => {
    items.value = [makeLocalRow('u-1')]
    totalItems.value = 1
    apiMock.mockResolvedValue({ ok: true, status: 200, data: serverRow('u-1', { contentPreview: 'patched' }) })
    expect(applyRealtimeMessage({ type: 'clipboard_updated', itemId: 'u-1' })).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(items.value[0].content).toBe('patched')
    expect(apiMock).toHaveBeenCalledWith('GET', '/api/clipboard/u-1')
  })
})
