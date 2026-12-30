// 缩略图缓存：内存 ObjectURL LRU（上限 80）+ IndexedDB Blob（thumbs store，总上限约 150MB，LRU 淘汰）
// 列表行只请求 /api/media/:id/preview?w=...，绝不下载 /download 原图。
import { apiBlob } from '@/api/client'
import { getUserScope } from '@/utils/userScope'
import { dbClearAll, dbDelete, dbEntries, dbGet, dbPut } from './clipboardDb'

const MEM_MAX = 80
const BLOB_MAX_BYTES = 150 * 1024 * 1024
const VALID_WIDTHS = [64, 128, 256, 600]

interface MemThumb {
  url: string
  size: number
  at: number
  pinnedCount: number
}

interface StoredThumb {
  blob: Blob
  at: number
  size: number
}

const memThumbs = new Map<string, MemThumb>() // key 为不含 user 前缀的 `${itemId}:${version}:${w}`
const inflight = new Map<string, Promise<string>>()
// 反向映射 itemId -> Set<memKey>，方便按条目淘汰/释放
const itemKeys = new Map<string, Set<string>>()

function scopePrefix(): string {
  return `${getUserScope() || 'anon'}:`
}

function normalizeWidth(w?: number): number {
  if (!w) return 128
  return VALID_WIDTHS.includes(w) ? w : VALID_WIDTHS.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a))
}

function makeKey(item: { id: string; contentVersion?: string }, width: number): string {
  return `${item.id}:${item.contentVersion || 'v1'}:${width}`
}

function touchMem(key: string, entry: MemThumb) {
  memThumbs.delete(key)
  entry.at = Date.now()
  memThumbs.set(key, entry)
}

function revokeEntry(key: string) {
  const entry = memThumbs.get(key)
  if (!entry) return
  try {
    URL.revokeObjectURL(entry.url)
  } catch {
    /* ignore */
  }
  memThumbs.delete(key)
  const itemId = key.split(':')[0]
  itemKeys.get(itemId)?.delete(key)
}

function trimMem() {
  while (memThumbs.size > MEM_MAX) {
    const oldestKey = memThumbs.keys().next().value
    if (!oldestKey) break
    // 优先淘汰非 pinned；若全部 pinned 也只淘汰最旧的（ObjectURL 仍可能被 img 引用时由调用方持有 url 字符串）
    revokeEntry(oldestKey)
  }
}

async function pruneStoredBlobs() {
  const prefix = scopePrefix()
  const all = await dbEntries<StoredThumb>('thumbs')
  const own = all.filter(([k]) => k.startsWith(prefix))
  let total = own.reduce((sum, [, v]) => sum + (v.size || v.blob?.size || 0), 0)
  if (total <= BLOB_MAX_BYTES) return
  own.sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
  for (const [fullKey, v] of own) {
    if (total <= BLOB_MAX_BYTES) break
    await dbDeleteRawThumb(fullKey)
    total -= v.size || v.blob?.size || 0
  }
}

async function dbDeleteRawThumb(fullKeyWithUser: string): Promise<void> {
  const prefix = scopePrefix()
  const rel = fullKeyWithUser.startsWith(prefix) ? fullKeyWithUser.slice(prefix.length) : fullKeyWithUser
  await dbDelete('thumbs', rel)
}

async function fetchPreviewBlob(itemId: string, width: number): Promise<Blob | null> {
  let res = await apiBlob('GET', `/api/media/${itemId}/preview?w=${width}`)
  if (res && res.status === 429) return null
  if (!res || !res.ok) {
    // 兼容旧后端：退回不带 w 的 /preview，绝不请求 /download
    res = await apiBlob('GET', `/api/media/${itemId}/preview`)
  }
  if (!res || !res.ok) return null
  return await res.blob()
}

/**
 * 获取缩略图 ObjectURL（同 key 并发合并）。内存命中 O(1)，其次 IndexedDB Blob，最后网络拉取。
 */
export async function getThumbnailObjectUrl(
  item: { id: string; contentVersion?: string },
  width?: number,
): Promise<string> {
  if (!item?.id) return ''
  const w = normalizeWidth(width)
  const key = makeKey(item, w)
  const memHit = memThumbs.get(key)
  if (memHit) {
    touchMem(key, memHit)
    return memHit.url
  }
  const pending = inflight.get(key)
  if (pending) return pending
  const p = (async () => {
    const storeKey = `${scopePrefix()}${key}`
    try {
      const stored = await dbGet<StoredThumb>('thumbs', key)
      if (stored?.blob) {
        void dbPut('thumbs', key, { ...stored, at: Date.now() })
        return cacheBlobUrl(key, item.id, stored.blob)
      }
      const blob = await fetchPreviewBlob(item.id, w)
      if (!blob) return ''
      cacheBlobUrl(key, item.id, blob)
      void dbPut('thumbs', key, { blob, at: Date.now(), size: blob.size } satisfies StoredThumb).then(() =>
        pruneStoredBlobs(),
      )
      return memThumbs.get(key)?.url || ''
    } catch {
      return ''
    } finally {
      inflight.delete(key)
      void storeKey
    }
  })()
  inflight.set(key, p)
  return p
}

function cacheBlobUrl(key: string, itemId: string, blob: Blob): string {
  const url = URL.createObjectURL(blob)
  memThumbs.set(key, { url, size: blob.size, at: Date.now(), pinnedCount: 0 })
  if (!itemKeys.has(itemId)) itemKeys.set(itemId, new Set())
  itemKeys.get(itemId)!.add(key)
  trimMem()
  return url
}

/** 释放某条目在内存中的缩略图 URL（列表彻底移除且不再展示时调用） */
export function releaseThumbnail(id: string, url?: string): void {
  for (const [key, entry] of [...memThumbs]) {
    if (key.split(':')[0] === id && (!url || entry.url === url)) revokeEntry(key)
  }
}

/** 清理不在 keepIds 集合内的缩略图内存 URL */
export function pruneThumbnails(keepIds: Iterable<string>): void {
  const keep = new Set(keepIds)
  for (const key of [...memThumbs.keys()]) {
    if (!keep.has(key.split(':')[0])) revokeEntry(key)
  }
}

export function releaseAllThumbnails(): void {
  for (const key of [...memThumbs.keys()]) revokeEntry(key)
}

/** 设置清理缓存：清内存 ObjectURL + IndexedDB 全部 thumbs */
export async function clearThumbnailCache(): Promise<void> {
  releaseAllThumbnails()
  await dbClearAll('thumbs')
}
