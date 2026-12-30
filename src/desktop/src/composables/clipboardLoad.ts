// === 剪贴板数据加载（SWR 快照 / 多页保留合并 / 分页竞态取消 / 图片缩略图 worker pool / WS 增量合并） ===
import { api } from '@/api/client'
import { useSonner } from './useSonner'
import { useI18n } from '@/composables/useI18n'
import {
  items,
  loading,
  isRevalidating,
  loadingMore,
  currentPage,
  currentNextCursor,
  pageSize,
  currentView,
  totalItems,
  mainTotalItems,
  loadError,
  hasMore,
  activeFilter,
  advancedFilters,
  searchQuery,
  maxHistoryCap,
  activeQueryKey,
  type ClipItem,
  clipViewSeg,
} from './clipboardState'
import { getCachedContent, cacheContent } from './clipboardCache'
import { setItemPreview, releaseRemovedObjectUrls } from './clipboardObjectUrls'
import { resolveDeviceName } from './useDevice'
import { isE2eItem, e2eDecryptBytes } from '@/utils/e2eCrypto'
import { detectContentKind } from '@/utils/clipboardContent'
import {
  getMemorySnapshot,
  loadPersistedSnapshot,
  saveQuerySnapshot,
} from '@/services/cache/querySnapshotCache'
import { getThumbnailObjectUrl, releaseThumbnail } from '@/services/cache/thumbnailCache'

const { tf } = useI18n()

// === B7：E2E 条目按需解密 ===

export async function decryptIfE2e(raw: string, metadata: unknown): Promise<string | null> {
  if (!isE2eItem(metadata)) return raw
  try {
    const myDeviceId = localStorage.getItem('clipsync-device-id') || ''
    if (!myDeviceId) return null
    const bytes = await e2eDecryptBytes((metadata as any).e2e, myDeviceId)
    return new TextDecoder().decode(bytes)
  } catch (e) {
    console.warn('[E2E] decrypt failed:', e)
    return null
  }
}

function itemVersionOf(raw: any): string | undefined {
  return raw?.contentVersion || raw?.updatedAt || (raw?.updated_at as string) || raw?.createdAt || undefined
}

function isItemSensitiveForCache(item: Pick<ClipItem, 'metadata' | 'isProtected'>): boolean {
  const m = item.metadata as any
  return isE2eItem(m) || !!item.isProtected || !!m?.protected || !!m?.sensitive
}

/** 详情/抽屉按需取全文：拉 /content →（E2E 则解密）→ 写缓存（敏感/E2E 只进内存）。返回明文；失败返回 null */
export async function fetchFullContentDecrypted(item: Pick<ClipItem, 'id' | 'metadata'> & Partial<ClipItem>): Promise<string | null> {
  try {
    const res = await api<{ contentEncrypted: string; metadata?: unknown; updatedAt?: string }>(
      'GET',
      `/api/clipboard/${item.id}/content`,
    )
    if (!res.ok || !res.data?.contentEncrypted) return null
    const meta = res.data.metadata ?? item.metadata
    const plain = await decryptIfE2e(res.data.contentEncrypted, meta)
    if (plain === null) return null
    cacheContent(item.id, plain, {
      persist: !isE2eItem(meta),
      sensitive: isItemSensitiveForCache({ metadata: meta, isProtected: item.isProtected }),
      version: res.data.updatedAt || item.contentVersion,
      metadata: meta,
    })
    return plain
  } catch (e) {
    console.warn('[E2E] fetch full content failed:', e)
    return null
  }
}

// 设备列表（用于筛选下拉），懒加载 + 内存缓存
let devicesCache: { id: string; name: string; platform?: string }[] = []

export function clearDevicesCache() {
  devicesCache = []
}

// === 删除感知（墓碑）同步游标 ===
const LAST_SYNC_KEY = 'clipsync-last-sync-at'
const SYNC_OVERLAP_MS = 5000

function touchLastSyncAt() {
  try {
    localStorage.setItem(LAST_SYNC_KEY, new Date(Date.now() - SYNC_OVERLAP_MS).toISOString())
  } catch {
    /* ignore */
  }
}

function isLocalId(id: string): boolean {
  return /^(local-|text-|img-|file-|browser-)/.test(id)
}

function matchesFilter(i: ClipItem, f = activeFilter.value): boolean {
  if (f === 'all') return true
  if (f === 'favorites') return !!i.isFavorite
  if (f === 'text') return i.type === 'text'
  if (f === 'images') return i.type === 'image'
  if (f === 'links') return i.type === 'link'
  if (f === 'files') return i.type === 'file'
  return true
}

export async function syncDeletions(): Promise<{ removed: number } | null> {
  try {
    const since = localStorage.getItem(LAST_SYNC_KEY)
    if (!since) {
      touchLastSyncAt()
      return { removed: 0 }
    }
    const res = await api('GET', `/api/clipboard/sync-deletions?since=${encodeURIComponent(since)}`)
    if (!res.ok || !Array.isArray(res.data?.deletions)) return null
    const deletedIds = new Set<string>(res.data.deletions.map((d: any) => d.itemId))
    if (res.data?.serverTime) {
      try {
        localStorage.setItem(
          LAST_SYNC_KEY,
          new Date(new Date(res.data.serverTime).getTime() - SYNC_OVERLAP_MS).toISOString(),
        )
      } catch {
        /* ignore */
      }
    }
    if (deletedIds.size === 0) return { removed: 0 }

    const removedItems = items.value.filter((i) => deletedIds.has(i.id))
    const kept = items.value.filter((i) => !deletedIds.has(i.id))
    const removed = removedItems.length
    if (removed > 0) {
      for (const r of removedItems) if (r.type === 'image') releaseThumbnail(r.id)
      releaseRemovedObjectUrls(kept)
      items.value = kept
      totalItems.value = Math.max(0, totalItems.value - removed)
      if (currentView.value !== 'archive') {
        mainTotalItems.value = Math.max(0, mainTotalItems.value - removed)
      }
    }
    return { removed }
  } catch (e: any) {
    console.warn('[Clipboard] syncDeletions failed:', e?.message || e)
    return null
  }
}

export function trimToMaxHistory() {
  const cap = maxHistoryCap.value
  if (!cap || cap <= 0) return
  if (items.value.length <= cap) return
  const kept = items.value.slice(0, cap)
  releaseRemovedObjectUrls(kept)
  items.value = kept
}

function formatBytesSafe(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** 解析服务端 metadata（兼容 JSON 字符串 / 对象 + protectionLevel） */
function normalizeMetadata(i: any): Record<string, any> {
  let meta: Record<string, any> = {}
  if (typeof i.metadata === 'string') {
    try {
      meta = JSON.parse(i.metadata) || {}
    } catch {
      meta = {}
    }
  } else if (i.metadata && typeof i.metadata === 'object') {
    meta = { ...i.metadata }
  }
  if (i.protectionLevel === 'advanced') meta.protected = true
  else if (i.protectionLevel === 'pin') meta.sensitive = true
  return meta
}

function buildFileContent(i: any, fallback: string): string {
  let content = fallback
  try {
    const meta = normalizeMetadata(i)
    if (Array.isArray(meta.files) && meta.files.length > 0) {
      content = JSON.stringify({
        name: meta.files[0]?.name || meta.originalName || '',
        files: meta.files.map((f: any) => ({
          fileId: f.fileId || f.filename || '',
          name: f.name || '',
          size: formatBytesSafe(Number(f.size) || 0),
          mimeType: f.mimeType || '',
        })),
        totalSize: formatBytesSafe(Number(meta.totalSize) || 0),
        totalCount: Number(meta.totalCount) || meta.files.length,
      })
    } else if (Array.isArray(meta.paths) && meta.paths.length > 0) {
      content = JSON.stringify({ name: meta.originalName || content, paths: meta.paths })
    }
  } catch {
    /* ignore */
  }
  let hasStructuredDisplay = false
  try {
    const p = JSON.parse(content)
    hasStructuredDisplay = !!(p && typeof p === 'object' && (Array.isArray(p.paths) || Array.isArray(p.files)))
  } catch {
    /* ignore */
  }
  if (content.length > 200 && !hasStructuredDisplay) {
    const meta = normalizeMetadata(i)
    if (meta.originalName) content = meta.originalName
    else if (meta.name) content = meta.name
    if (content.length > 200 && i.contentPreview) {
      content = String(i.contentPreview).split(/[/\\]/).pop() || String(i.contentPreview)
    }
  }
  return content
}

/** 统一服务端条目 → ClipItem 映射（列表、WS 单条/批量、局部 patch 共用） */
export function normalizeServerItem(raw: any, existing?: ClipItem): ClipItem {
  const type = (raw.contentType || raw.type || 'text') as ClipItem['type']
  const isImage = type === 'image'
  const meta = normalizeMetadata(raw)
  const contentVersion = itemVersionOf(raw)
  const versionUnchanged = !!existing && !!contentVersion && existing.contentVersion === contentVersion
  const cachedContent = isImage ? '' : versionUnchanged && existing.content ? '' : getCachedContent(raw.id)
  let content: string
  if (isImage) {
    content = existing?.content && existing.content.startsWith('data:') ? existing.content : ''
  } else {
    if (existing?.content && (versionUnchanged || raw.contentPreview === undefined)) {
      content = existing.content
    } else {
      content = cachedContent || raw.contentPreview || raw.content || ''
    }
    if (type === 'file') content = buildFileContent(raw, content)
  }
  const isBlobPreview = !!existing?.preview && existing.preview.startsWith('blob:')
  const preview = isImage
    ? isBlobPreview
      ? existing!.preview!
      : existing?.preview && existing.preview.startsWith('data:')
        ? existing.preview
        : ''
    : content
  const createdAtMs = raw.createdAt ? new Date(raw.createdAt).getTime() : Date.now()
  const base: ClipItem = {
    id: raw.id,
    type,
    content,
    preview,
    source: raw.sourceDevice?.name || raw.deviceName || existing?.source || 'Server',
    timestamp: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
    selected: existing?.selected ?? false,
    isFavorite: raw.isFavorite !== undefined ? !!raw.isFavorite : !!existing?.isFavorite,
    favoritedAt: raw.favoritedAt
      ? new Date(raw.favoritedAt).getTime()
      : existing?.favoritedAt,
    metadata: meta,
    contentSize: raw.contentSize ?? existing?.contentSize,
    sourceDeviceId: raw.sourceDevice?.id || raw.sourceDeviceId || existing?.sourceDeviceId || undefined,
    tags: Array.isArray(meta.tags) ? meta.tags : undefined,
    pinned: raw.pinned !== undefined ? !!raw.pinned : meta.pinned === true || (raw.metadata === undefined && !!existing?.pinned),
    isProtected:
      meta.protected === true ||
      meta.sensitive === true ||
      !!(raw.protectionLevel && raw.protectionLevel !== 'none'),
    isArchived: raw.archived !== undefined ? !!raw.archived : raw.isArchived !== undefined ? !!raw.isArchived : !!existing?.isArchived,
    expiresAt: raw.expiresAt !== undefined ? raw.expiresAt : raw.expires_at !== undefined ? raw.expires_at : existing?.expiresAt ?? null,
    ocrText: raw.ocrText !== undefined ? raw.ocrText || '' : existing?.ocrText,
    contentVersion,
  }
  base.contentKind = detectContentKind({ type: base.type, content: base.content, preview: base.preview })
  return base
}

// === 请求竞态控制：非 append 与 append 独立 controller ===
let loadSeq = 0
let activeListController: AbortController | null = null
let appendSeq = 0

interface ListQueryContext {
  view: 'all' | 'archive'
  loadFavorites: boolean
  contentType: string
  q: string
}

function buildQuery(opts?: { page?: number; append?: boolean; all?: boolean; favorite?: boolean; view?: 'all' | 'archive'; limit?: number }) {
  const page = opts?.page ?? 1
  const append = opts?.append ?? false
  const loadAll = opts?.all ?? false
  const seg = clipViewSeg.value
  const loadFavorites = opts?.favorite ?? (opts?.view ? false : seg === 'fav')
  const view: 'all' | 'archive' = opts?.view || (opts?.favorite ? 'all' : seg === 'archive' ? 'archive' : currentView.value)
  const limit = opts?.limit ?? (loadAll ? 500 : pageSize.value)
  const favParam = loadFavorites ? '&favorites=true' : ''
  const viewParam = view === 'archive' ? '&view=archive' : ''
  const filterToContentType: Record<string, string> = { text: 'text', images: 'image', links: 'link', files: 'file' }
  const contentType = !loadAll && !loadFavorites ? filterToContentType[activeFilter.value] || '' : ''
  const typeParam = contentType ? `&contentType=${encodeURIComponent(contentType)}` : ''
  const af = advancedFilters.value
  const advParts: string[] = []
  if (af.deviceId && af.deviceId.trim()) advParts.push(`deviceId=${encodeURIComponent(af.deviceId.trim())}`)
  if (af.dateFrom && af.dateFrom.trim()) advParts.push(`dateFrom=${encodeURIComponent(af.dateFrom.trim())}`)
  if (af.dateTo && af.dateTo.trim()) advParts.push(`dateTo=${encodeURIComponent(af.dateTo.trim())}`)
  const advParamStr = advParts.length > 0 ? `&${advParts.join('&')}` : ''
  const q = searchQuery.value.trim()
  const searchParam = q ? `&search=${encodeURIComponent(q)}` : ''
  return {
    page,
    append,
    limit,
    view,
    loadFavorites,
    contentType,
    q,
    queryKey: JSON.stringify({ view, loadFavorites, loadAll, contentType, q, af: { ...af }, limit }),
    buildUrl(cursor?: string | null, explicitPage = page) {
      const cursorParam = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      return `/api/clipboard?page=${explicitPage}&limit=${limit}${loadAll ? '&all=true' : ''}${favParam}${typeParam}${advParamStr}${viewParam}${searchParam}${cursorParam}`
    },
  }
}

/** 判断条目是否属于当前列表视图/筛选（用于 WS 增量与 SWR 过滤） */
export function itemMatchesCurrentView(item: ClipItem, ctx?: { view?: 'all' | 'archive'; loadFavorites?: boolean }): boolean {
  const view = ctx?.view ?? (clipViewSeg.value === 'archive' ? 'archive' : currentView.value)
  if (view === 'archive' ? !item.isArchived : !!item.isArchived) return false
  const loadFavorites = ctx?.loadFavorites ?? clipViewSeg.value === 'fav'
  if (loadFavorites && !item.isFavorite) return false
  if (!matchesFilter(item)) return false
  const af = advancedFilters.value
  if (af.deviceId && item.sourceDeviceId !== af.deviceId) return false
  if (af.dateFrom && item.timestamp < new Date(af.dateFrom).getTime()) return false
  if (af.dateTo && item.timestamp > new Date(af.dateTo).getTime() + 86400_000) return false
  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    const hay = `${item.content || ''}\n${item.preview || ''}\n${item.ocrText || ''}`.toLowerCase()
    if (!hay.includes(q)) return false
  }
  return true
}

/** 合并服务端第一页与现有已加载多页：保留尾部窗口、selected、复用引用与 preview、去重 */
export function mergeServerPage(
  current: ClipItem[],
  pageItems: ClipItem[],
  serverTotal: number,
  limit: number,
  preserveTail = true,
): ClipItem[] {
  const prevById = new Map(current.map((i) => [i.id, i]))
  const localOptimistic = current.filter((i) => {
    if (!isLocalId(i.id)) return false
    if (i.type === 'file') return false
    const lp = (i.content || '').slice(0, 100)
    return lp && !pageItems.some((s) => (s.content || '').slice(0, 100) === lp)
  })

  const merged: ClipItem[] = []
  const seen = new Set<string>()
  for (const s of pageItems) {
    if (seen.has(s.id)) continue
    seen.add(s.id)
    const prev = prevById.get(s.id)
    if (prev) {
      // 复用对象引用原地更新，减少行组件重渲染；selected 与 blob preview 绝不丢
      const keepSelected = prev.selected
      const keepPreview = prev.preview && prev.preview.startsWith('blob:') ? prev.preview : s.preview
      Object.assign(prev, s, {
        selected: keepSelected,
        preview: keepPreview || prev.preview,
        contentVersion: s.contentVersion || prev.contentVersion,
      })
      merged.push(prev)
    } else {
      merged.push(s)
    }
  }

  if (preserveTail) {
    const firstPageIds = new Set(pageItems.map((s) => s.id))
    for (const old of current) {
      if (isLocalId(old.id) || firstPageIds.has(old.id) || seen.has(old.id)) continue
      // 过滤不再匹配当前筛选或已归档/未归档切换的尾部项
      if (!itemMatchesCurrentView(old)) continue
      seen.add(old.id)
      merged.push(old)
    }
  }

  const combined = [...localOptimistic.filter((l) => !seen.has(l.id)), ...merged]
  // 若服务端总数缩水，裁剪超出有效范围且非乐观的旧尾部，但绝不小于本次返回的第一页
  let result = combined
  if (preserveTail && serverTotal >= pageItems.length && serverTotal < current.length) {
    const optCount = combined.filter((c) => isLocalId(c.id)).length
    const maxKeep = Math.max(pageItems.length, Math.min(current.length, serverTotal + optCount))
    const nonOptCount = maxKeep - optCount
    const nonOpt = combined.filter((c) => !isLocalId(c.id)).slice(0, Math.max(0, nonOptCount))
    const optsOnly = combined.filter((c) => isLocalId(c.id))
    result = [...optsOnly, ...nonOpt]
  }
  return result
}

export async function loadClipboardItems(opts?: {
  page?: number
  append?: boolean
  all?: boolean
  favorite?: boolean
  view?: 'all' | 'archive'
  limit?: number
  silent?: boolean
}): Promise<boolean> {
  const qctx = buildQuery(opts)
  const { page, append, limit, view, loadFavorites } = qctx
  const isFirstPageNonAppend = !append

  // controller 管理：非 append 取消上一次非 append；append 用独立信号不被误杀
  let controller: AbortController | null = null
  let myLoadSeq = 0
  let myAppendSeq = 0
  if (append) {
    myAppendSeq = ++appendSeq
    loadingMore.value = true
  } else {
    activeListController?.abort()
    controller = new AbortController()
    activeListController = controller
    myLoadSeq = ++loadSeq
    if (page === 1) currentPage.value = 1
  }

  currentView.value = view
  const signal = controller?.signal

  // SWR 快照：仅非 append 第一页读取；命中立即展示并进入 isRevalidating
  let snapshotShown = false
  const memSnap = isFirstPageNonAppend ? getMemorySnapshot(qctx.queryKey) : undefined
  if (isFirstPageNonAppend) {
    const queryChanged = activeQueryKey.value !== qctx.queryKey
    if (memSnap && (items.value.length === 0 || queryChanged)) {
      const prevSelected = new Map(items.value.map((i) => [i.id, i.selected]))
      items.value = memSnap.items.map((s) => ({ ...s, selected: prevSelected.get(s.id) ?? false }))
      totalItems.value = memSnap.total
      if (view !== 'archive' && !loadFavorites) mainTotalItems.value = memSnap.total
      currentNextCursor.value = memSnap.nextCursor ?? null
      snapshotShown = true
    }
    activeQueryKey.value = qctx.queryKey
    if (items.value.length === 0 && !snapshotShown && !opts?.silent) {
      const persisted = await loadPersistedSnapshot(qctx.queryKey, 80)
      if (persisted && items.value.length === 0 && (!controller || activeListController === controller)) {
        items.value = persisted.items.map((s) => ({ ...s }))
        totalItems.value = persisted.total
        if (view !== 'archive' && !loadFavorites) mainTotalItems.value = persisted.total
        snapshotShown = true
      }
    }
    if (items.value.length === 0 && !snapshotShown && !opts?.silent) loading.value = true
    else isRevalidating.value = true
  }

  const cursorToUse = append && currentNextCursor.value ? currentNextCursor.value : null
  try {
    const res = await api('GET', qctx.buildUrl(cursorToUse, page), undefined, signal ? { signal } : undefined)
    if (res.aborted || signal?.aborted) return false
    if (append && myAppendSeq !== appendSeq) return false
    if (!append && myLoadSeq !== loadSeq) return false

    if (res.ok && Array.isArray(res.data?.items)) {
      touchLastSyncAt()
      loadError.value = null
      const rawList: any[] = res.data.items
      if (rawList.length === 0 && append) {
        totalItems.value = items.value.length
        if (view !== 'archive' && !loadFavorites) mainTotalItems.value = totalItems.value
        currentNextCursor.value = null
        return true
      }
      const serverTotal: number = res.data?.pagination?.total ?? rawList.length
      const nextCursor: string | null = res.data?.pagination?.nextCursor ?? null
      totalItems.value = serverTotal
      if (view !== 'archive' && !loadFavorites) mainTotalItems.value = serverTotal
      if (!append) {
        currentPage.value = page
        currentNextCursor.value = nextCursor
      } else if (nextCursor) {
        currentNextCursor.value = nextCursor
      }

      const prevById = new Map(items.value.map((i) => [i.id, i]))
      const serverItems = rawList.map((raw) => normalizeServerItem(raw, prevById.get(raw.id)))

      if (append) {
        const existingIds = new Set(items.value.map((i) => i.id))
        const merged = items.value.slice()
        for (const s of serverItems) {
          if (!existingIds.has(s.id)) merged.push(s)
        }
        releaseRemovedObjectUrls(merged)
        items.value = merged
      } else {
        const merged = mergeServerPage(items.value, serverItems, serverTotal, limit, true)
        releaseRemovedObjectUrls(merged)
        items.value = merged
        saveQuerySnapshot(qctx.queryKey, merged, serverTotal, nextCursor)
      }
      trimToMaxHistory()

      const imageQueue = items.value.filter((i) => i.type === 'image' && !i.preview)
      if (imageQueue.length) void loadImagesFromQueue(imageQueue)
      return true
    } else {
      // 失败且已有列表展示时不清空列表、不弹全屏错误页
      const hasVisible = items.value.length > 0
      if (!hasVisible) {
        const { show: showToast, rateLimited } = useSonner()
        if (res.status === 429) {
          if (res.retryAfter && res.retryAfter > 0) rateLimited(res.retryAfter)
          else showToast(tf('rate_limit_warn', '操作过于频繁，请稍后再试'), 'warning', 4000)
        } else if (res.status >= 500) {
          showToast(tf('clip_server_error', '服务器错误 ({status})', { status: res.status }), 'error')
        }
        loadError.value =
          res.error || tf('clip_load_fail_status', '加载失败 ({status})', { status: res.status || 'network' })
      } else if (res.status === 429) {
        useSonner().rateLimited(res.retryAfter && res.retryAfter > 0 ? res.retryAfter : 10)
      }
      return false
    }
  } catch (e: any) {
    if (signal?.aborted || e?.name === 'AbortError') return false
    console.warn(`[Clipboard] loadClipboardItems error: page=${page}`, e?.message || e)
    if (items.value.length === 0) {
      loadError.value = e?.message || tf('load_failed_title', '加载失败')
    }
    return false
  } finally {
    if (append) {
      if (myAppendSeq === appendSeq) loadingMore.value = false
    } else if (!controller || activeListController === controller) {
      loading.value = false
      isRevalidating.value = false
    }
  }
}

export async function loadMore() {
  if (loadingMore.value || !hasMore.value) return
  const next = currentPage.value + 1
  try {
    const ok = await loadClipboardItems({ page: next, append: true })
    if (ok) currentPage.value = next
  } catch (e) {
    console.error(`[Clipboard] loadMore page ${next} threw exception:`, e)
  }
}

// === 高级搜索：设备列表 ===
export async function loadDevices(): Promise<{ id: string; name: string; platform?: string }[]> {
  if (devicesCache.length > 0) return devicesCache
  try {
    const res = await api('GET', '/api/devices')
    const list = Array.isArray(res.data) ? res.data : res.data?.devices
    if (res.ok && Array.isArray(list)) {
      devicesCache = list.map((d: any) => ({
        id: d.id,
        name: resolveDeviceName(d),
        platform: d.platform,
      }))
    }
  } catch (e: any) {
    console.warn('[Clipboard] loadDevices failed:', e?.message || e)
  }
  return devicesCache
}

export async function updateItemContent(
  itemId: string,
  payload: {
    metadata?: Record<string, any>
    content?: string
    contentPreview?: string
    contentSize?: number
  },
): Promise<boolean> {
  try {
    const res = await api('PUT', `/api/clipboard/${itemId}`, payload)
    if (!res.ok) {
      console.warn('[Clipboard] updateItemContent failed:', res.status, res.error)
      return false
    }
    const updated = res.data
    if (updated) {
      const item = items.value.find((i) => i.id === itemId)
      if (item) {
        if (updated.metadata !== undefined) {
          item.metadata = updated.metadata
          item.tags = Array.isArray(updated.metadata?.tags) ? updated.metadata.tags : item.tags
          item.isProtected = !!(updated.metadata && updated.metadata.protected === true)
        }
        if (updated.contentPreview !== undefined) item.preview = updated.contentPreview
        if (updated.contentSize !== undefined) item.contentSize = updated.contentSize
        if (updated.sourceDeviceId !== undefined) item.sourceDeviceId = updated.sourceDeviceId
        item.contentVersion = updated.updatedAt || item.contentVersion
      }
    }
    return true
  } catch (e: any) {
    console.warn('[Clipboard] updateItemContent error:', e?.message || e)
    return false
  }
}

export function clearAdvancedFilters() {
  advancedFilters.value = { deviceId: '', dateFrom: '', dateTo: '' }
  loadClipboardItems({ page: 1, append: false })
}

// === 图片缩略图队列：worker pool 并发 4，空位立即补下一个 ===
let imageLoadVersion = 0
const IMAGE_CONCURRENCY = 4
const queuedImageIds = new Set<string>()

async function loadOneImagePreview(item: ClipItem, version: number): Promise<void> {
  try {
    if (isE2eItem(item.metadata)) {
      // E2E 图片：preview 端点是密文无法直接渲染，按需走 /content 解密成内存 ObjectURL
      const res = await api<{ contentEncrypted?: string; metadata?: unknown }>(
        'GET',
        `/api/clipboard/${item.id}/content`,
      )
      if (version !== imageLoadVersion || !res.ok || !res.data?.contentEncrypted) return
      const meta = res.data.metadata ?? item.metadata
      const plain = await decryptIfE2e(res.data.contentEncrypted, meta)
      if (!plain || version !== imageLoadVersion) return
      let renderUrl = ''
      if (plain.startsWith('data:')) {
        const [header, b64] = plain.split(',')
        const mime = header.match(/data:([^;]+)/)?.[1] || 'image/png'
        const bin = atob(b64 || '')
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        renderUrl = URL.createObjectURL(new Blob([bytes], { type: mime }))
      }
      const current = items.value.find((x) => x.id === item.id)
      if (current && renderUrl) setItemPreview(current, renderUrl)
      return
    }

    const url = await getThumbnailObjectUrl({ id: item.id, contentVersion: item.contentVersion }, 128)
    if (!url || version !== imageLoadVersion) return
    const current = items.value.find((x) => x.id === item.id)
    if (current && current.type === 'image') {
      // 仅当仍是新缩略图 URL（未被更新版本替换）时设置
      setItemPreview(current, url)
    }
  } catch (e) {
    console.warn(`[Clipboard] thumbnail load failed ${item.id}:`, e)
  }
}

export async function loadImagesFromQueue(queue: ClipItem[]): Promise<void> {
  const fresh = queue.filter((i) => i && i.id && i.type === 'image' && !i.preview && !queuedImageIds.has(i.id))
  if (!fresh.length) return
  // 普通入队不递增全局版本（避免新一批把上一批在途结果作废导致永久缺图）；
  // 仅 cancelImageQueue（登出/重置）递增版本取消全部在途任务。
  const version = imageLoadVersion
  for (const item of fresh) queuedImageIds.add(item.id)
  let idx = 0
  const worker = async () => {
    while (idx < fresh.length) {
      const task = fresh[idx++]
      await loadOneImagePreview(task, version)
      queuedImageIds.delete(task.id)
    }
  }
  const workers = Array.from({ length: Math.min(IMAGE_CONCURRENCY, fresh.length) }, () => worker())
  await Promise.all(workers)
}

/** 主动作废旧图片队列（例如登出时） */
export function cancelImageQueue() {
  imageLoadVersion++
  queuedImageIds.clear()
}

// === WebSocket 增量合并 ===

function sortPinnedStable(list: ClipItem[]): ClipItem[] {
  // 保持数组内 pinned 在前、其余保持传入相对顺序
  const pinned = list.filter((i) => i.pinned)
  const rest = list.filter((i) => !i.pinned)
  return [...pinned, ...rest]
}

function removeIdsLocally(ids: Set<string>): { removed: number; removedArchive: boolean } {
  if (ids.size === 0) return { removed: 0, removedArchive: false }
  const removedItems = items.value.filter((i) => ids.has(i.id))
  if (!removedItems.length) return { removed: 0, removedArchive: false }
  const kept = items.value.filter((i) => !ids.has(i.id))
  for (const r of removedItems) if (r.type === 'image') releaseThumbnail(r.id)
  releaseRemovedObjectUrls(kept)
  items.value = kept
  totalItems.value = Math.max(0, totalItems.value - removedItems.length)
  const anyNonArchive = removedItems.some((i) => !i.isArchived)
  if (currentView.value !== 'archive' || anyNonArchive) {
    mainTotalItems.value = Math.max(0, mainTotalItems.value - removedItems.length)
  }
  return { removed: removedItems.length, removedArchive: !anyNonArchive }
}

function silentReconcileFirstPage() {
  void loadClipboardItems({ page: 1, append: false, silent: true }).catch(() => {})
}

/**
 * WS 增量消息入口：返回 true 表示已本地增量处理（调用方无需 refresh），false 表示需外部兜底刷新。
 */
export function applyRealtimeMessage(data: any): boolean {
  if (!data || typeof data.type !== 'string') return false
  const type = data.type

  if (type === 'new_clipboard' || type === 'clipboard.batch' || type === 'items_added') {
    const rawList: any[] = data.item ? [data.item] : Array.isArray(data.items) ? data.items : []
    if (!rawList.length) {
      silentReconcileFirstPage()
      return true
    }
    let needSilentPage = false
    const incoming: ClipItem[] = []
    for (const raw of rawList) {
      if (!raw || !raw.id) {
        needSilentPage = true
        continue
      }
      const existing = items.value.find((i) => i.id === raw.id)
      const hasSummary =
        raw.contentPreview !== undefined ||
        raw.content !== undefined ||
        raw.metadata !== undefined ||
        raw.isFavorite !== undefined ||
        raw.isArchived !== undefined ||
        raw.archived !== undefined
      if (!existing && !hasSummary) {
        needSilentPage = true
        continue
      }
      const normalized = normalizeServerItem(raw, existing)
      if (existing) {
        // 已存在则局部合并，不重复插入
        const mergedIdx = items.value.findIndex((i) => i.id === raw.id)
        const next = items.value.slice()
        next[mergedIdx] = { ...existing, ...normalized, selected: existing.selected, preview: normalized.preview || existing.preview }
        items.value = next
        continue
      }
      incoming.push(normalized)
    }

    if (incoming.length > 0) {
      // 批量按 preview 与本地乐观临时项去重替换
      let current = items.value.slice()
      const optimisticRemoved: string[] = []
      for (const inc of incoming) {
        const p100 = (inc.content || '').slice(0, 100)
        const dupLocal = current.find(
          (o) => isLocalId(o.id) && o.type === inc.type && p100 && (o.content || '').slice(0, 100) === p100,
        )
        if (dupLocal) {
          inc.selected = dupLocal.selected
          optimisticRemoved.push(dupLocal.id)
        }
      }
      if (optimisticRemoved.length) {
        const drop = new Set(optimisticRemoved)
        current = current.filter((o) => !drop.has(o.id))
      }
      const fitting = incoming.filter((inc) => itemMatchesCurrentView(inc))
      if (fitting.length > 0) {
        const existingIds = new Set(current.map((c) => c.id))
        const toInsert = fitting.filter((f) => !existingIds.has(f.id))
        // 未置顶新条目插到非 pinned 区最前（整体 pinned 保持在前）
        const firstNonPinned = current.findIndex((c) => !c.pinned)
        const insertAt = firstNonPinned < 0 ? current.length : firstNonPinned
        const next = [...current.slice(0, insertAt), ...toInsert, ...current.slice(insertAt)]
        items.value = sortPinnedStable(next)
        totalItems.value += toInsert.length
        if (currentView.value !== 'archive') mainTotalItems.value += toInsert.length
        // 触发图片缩略图队列按需加载
        const imgs = toInsert.filter((i) => i.type === 'image' && !i.preview)
        if (imgs.length) void loadImagesFromQueue(imgs)
      }
    }
    if (needSilentPage) silentReconcileFirstPage()
    return true
  }

  if (type === 'clipboard_updated' || type === 'clipboard_favorite') {
    const raw = data.item && typeof data.item === 'object' ? data.item : null
    const targetId: string | undefined = raw?.id || data.itemId || data.id
    if (!targetId) {
      silentReconcileFirstPage()
      return true
    }
    const applyPatch = (patchRaw: any) => {
      const idx = items.value.findIndex((i) => i.id === targetId)
      const prev = idx >= 0 ? items.value[idx] : undefined
      if (type === 'clipboard_favorite' || (patchRaw.isFavorite !== undefined && !patchRaw.contentPreview && !patchRaw.metadata)) {
        if (prev) {
          const fav = patchRaw.isFavorite !== undefined ? !!patchRaw.isFavorite : data.isFavorite !== undefined ? !!data.isFavorite : prev.isFavorite
          prev.isFavorite = fav
          prev.favoritedAt = fav ? prev.favoritedAt || Date.now() : undefined
        }
      }
      if (!prev && !raw) return
      const merged: ClipItem = prev
        ? {
            ...prev,
            isFavorite: patchRaw.isFavorite !== undefined ? !!patchRaw.isFavorite : prev.isFavorite,
            favoritedAt: patchRaw.favoritedAt
              ? new Date(patchRaw.favoritedAt).getTime()
              : patchRaw.isFavorite === false
                ? undefined
                : prev.favoritedAt,
            isArchived: patchRaw.archived !== undefined ? !!patchRaw.archived : patchRaw.isArchived !== undefined ? !!patchRaw.isArchived : prev.isArchived,
            metadata: patchRaw.metadata !== undefined ? { ...prev.metadata, ...normalizeMetadata(patchRaw) } : prev.metadata,
            pinned: patchRaw.metadata?.pinned !== undefined ? !!patchRaw.metadata.pinned : prev.pinned,
            isProtected:
              patchRaw.protectionLevel !== undefined || patchRaw.metadata !== undefined
                ? (normalizeMetadata(patchRaw).protected === true ||
                    normalizeMetadata(patchRaw).sensitive === true ||
                    !!(patchRaw.protectionLevel && patchRaw.protectionLevel !== 'none'))
                : prev.isProtected,
            content:
              patchRaw.content !== undefined
                ? patchRaw.content
                : patchRaw.contentPreview !== undefined && (!prev.content || prev.content === prev.preview)
                  ? patchRaw.contentPreview
                  : prev.content,
            preview:
              prev.preview && prev.preview.startsWith('blob:')
                ? prev.preview
                : patchRaw.contentPreview !== undefined
                  ? patchRaw.contentPreview
                  : prev.preview,
            contentSize: patchRaw.contentSize ?? prev.contentSize,
            ocrText: patchRaw.ocrText !== undefined ? patchRaw.ocrText : prev.ocrText,
            contentVersion: patchRaw.updatedAt || prev.contentVersion,
          }
        : normalizeServerItem(patchRaw)
      merged.contentKind = detectContentKind({ type: merged.type, content: merged.content, preview: merged.preview })
      // 若更新后不再符合当前视图（例如归档、取消收藏、类型变更）则移出列表并减一次计数
      const favViewActive = clipViewSeg.value === 'fav' || activeFilter.value === 'favorites'
      const outOfView =
        (currentView.value === 'archive' && !merged.isArchived) ||
        (currentView.value !== 'archive' && merged.isArchived && patchRaw.archived === true) ||
        (favViewActive && !merged.isFavorite) ||
        !matchesFilter(merged)
      if (outOfView && prev) {
        removeIdsLocally(new Set([targetId]))
      } else if (prev) {
        const next = items.value.slice()
        next[idx] = merged
        items.value = merged.pinned !== prev.pinned ? sortPinnedStable(next) : next
      } else if (merged.isArchived === (currentView.value === 'archive') && !outOfView && merged.content) {
        items.value = [merged, ...items.value]
        totalItems.value += 1
        if (currentView.value !== 'archive') mainTotalItems.value += 1
      }
    }

    if (raw) {
      applyPatch(raw)
    } else {
      // 无 item body：patch 可确定字段；若无任何可确定字段则静默拉单条详情（不闪骨架）
      const hasDeterministic = data.isFavorite !== undefined || data.isArchived !== undefined || data.archived !== undefined
      if (hasDeterministic) {
        applyPatch({ isFavorite: data.isFavorite, archived: data.archived })
      } else {
        void api('GET', `/api/clipboard/${targetId}`)
          .then((res) => {
            if (res.ok && res.data) applyPatch(res.data)
          })
          .catch(() => {})
      }
    }
    return true
  }

  if (type === 'clipboard_deleted') {
    const rawIds: unknown[] = []
    if (Array.isArray(data.ids)) rawIds.push(...data.ids)
    if (Array.isArray(data.itemIds)) rawIds.push(...data.itemIds)
    if (Array.isArray(data.items)) for (const it of data.items) if (it?.id) rawIds.push(it.id)
    if (data.id) rawIds.push(data.id)
    if (data.itemId) rawIds.push(data.itemId)
    const ids = new Set(rawIds.map(String).filter(Boolean))
    if (!ids.size) {
      silentReconcileFirstPage()
      return true
    }
    removeIdsLocally(ids)
    return true
  }

  return false
}

// ============ AI 数据刷新事件监听 ============
import { onAiDataRefresh } from './useAiDataRefresh'

if (typeof window !== 'undefined' && !(window as any).__clipboardAiRefreshInited) {
  ;(window as any).__clipboardAiRefreshInited = true

  onAiDataRefresh((event) => {
    if (event.type === 'clipboard') {
      // AI 工具变更后静默合并第一页（不闪骨架、保留多页与勾选）
      loadClipboardItems({ page: 1, append: false, silent: true }).catch(() => {})
    }
  })
}
