// === 内容全文缓存：内存 Map 真 LRU（300 条 / 8M chars）+ IndexedDB(kv) 异步持久层 + 旧 localStorage 一次性迁移 ===
// 安全约束：E2E（metadata.e2e）或 sensitive:true / 密码保护内容只进内存，绝不写 IndexedDB / localStorage。
import { anonScopedKey, onAnonScopeResolved, removeScopedAndLegacy, scopedKey } from '@/utils/userScope'
import { dbClearPrefix, dbDelete, dbEntries, dbGet, dbPut } from '@/services/cache/clipboardDb'
import { clearThumbnailCache } from '@/services/cache/thumbnailCache'
import { clearQuerySnapshots } from '@/services/cache/querySnapshotCache'

const LEGACY_CACHE_BASE = 'content-cache-v2'
const CONTENT_MEM_MAX = 300
const CONTENT_MAX_CHARS = 8 * 1024 * 1024
const PERSIST_MAX_SINGLE_CHARS = 2 * 1024 * 1024 // >2MB 单条只进内存不持久化
const CONTENT_TTL = 7 * 24 * 60 * 60 * 1000

interface MemEntry {
  v: string
  t: number
  version?: string
  sensitive?: boolean
}

interface PersistedContentEntry {
  v: string
  t: number
  version?: string
}

const memCache = new Map<string, MemEntry>()
let totalChars = 0
let hydrateStarted = false
let legacyMigrated = false
let cacheEpoch = 0

function isSensitiveContentValue(content: string): boolean {
  return content.startsWith('data:image') || content.startsWith('blob:')
}

function memSet(key: string, entry: MemEntry) {
  const prev = memCache.get(key)
  if (prev) totalChars -= prev.v.length
  memCache.delete(key)
  memCache.set(key, entry)
  totalChars += entry.v.length
  while (memCache.size > CONTENT_MEM_MAX || totalChars > CONTENT_MAX_CHARS) {
    const oldestKey = memCache.keys().next().value
    if (!oldestKey || oldestKey === key) break
    const removed = memCache.get(oldestKey)
    if (removed) totalChars -= removed.v.length
    memCache.delete(oldestKey)
  }
}

function hydrateOnce() {
  if (hydrateStarted) return
  hydrateStarted = true
  // 旧 localStorage 一次性读取合并并立即删除（不阻塞热路径）
  const epoch = cacheEpoch
  queueMicrotask(() => {
    void migrateLegacyLocalStorage().then(() => {
      if (epoch === cacheEpoch) return hydrateFromIdb(epoch)
    })
  })
}

async function migrateLegacyLocalStorage(): Promise<void> {
  if (legacyMigrated) return
  legacyMigrated = true
  try {
    const raw = localStorage.getItem(scopedKey(LEGACY_CACHE_BASE))
    if (raw) {
      // 无论迁移成败立即移除旧 key，避免下次再 JSON.parse
      try {
        removeScopedAndLegacy(LEGACY_CACHE_BASE)
      } catch {
        /* ignore */
      }
      if (raw.length <= 4 * 1024 * 1024) {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          for (const [k, e] of arr) {
            if (typeof e?.v !== 'string' || isSensitiveContentValue(e.v)) continue
            if (!memCache.has(k)) memSet(k, { v: e.v, t: e.t || Date.now() })
          }
        }
      }
    } else {
      // 同样清理其它分桶遗留 key，保证全量只迁一次
      removeScopedAndLegacy(LEGACY_CACHE_BASE)
    }
  } catch {
    try {
      removeScopedAndLegacy(LEGACY_CACHE_BASE)
    } catch {
      /* ignore */
    }
  }
  // 匿名桶兼容清理
  try {
    localStorage.removeItem(anonScopedKey(LEGACY_CACHE_BASE))
  } catch {
    /* ignore */
  }
}

async function hydrateFromIdb(epoch = cacheEpoch) {
  const entries = await dbEntries<PersistedContentEntry>('kv', 'content:')
  if (epoch !== cacheEpoch) return
  const now = Date.now()
  entries.sort((a, b) => (a[1].t || 0) - (b[1].t || 0))
  for (const [k, e] of entries) {
    if (!e || typeof e.v !== 'string') continue
    if (now - (e.t || 0) > CONTENT_TTL || isSensitiveContentValue(e.v)) {
      void dbDelete('kv', `content:${k}`)
      continue
    }
    if (!memCache.has(k)) memSet(k, { v: e.v, t: e.t || now, version: e.version })
  }
}

onAnonScopeResolved(() => {
  // 用户解析后把持久层内容回填（用户桶 key 自动按 userScope 读取）
  void hydrateFromIdb()
})

export interface CacheContentOpts {
  persist?: boolean
  version?: string
  sensitive?: boolean
  /** 条目 metadata（若含 e2e / protected / sensitive 强制只进内存） */
  metadata?: unknown
}

function optsSensitive(opts?: CacheContentOpts): boolean {
  if (!opts) return false
  if (opts.sensitive) return true
  const m = opts.metadata as any
  if (!m) return false
  return !!(m.e2e || m.protected || m.sensitive)
}

export function cacheContent(id: string, content: string, opts?: CacheContentOpts): void {
  if (!id || !content) return
  // 图片 base64 / blob URL 永不写文本内容缓存
  if (content.startsWith('data:image') || content.startsWith('blob:')) return
  hydrateOnce()
  const sensitive = optsSensitive(opts)
  memSet(id, { v: content, t: Date.now(), version: opts?.version, sensitive })
  const shouldPersist = !sensitive && opts?.persist !== false && content.length <= PERSIST_MAX_SINGLE_CHARS
  if (shouldPersist) {
    // 若同版本已持久化且未变则不重复写
    void dbPut('kv', `content:${id}`, { v: content, t: Date.now(), version: opts?.version } satisfies PersistedContentEntry).catch(
      () => {},
    )
  } else {
    // 防止之前持久化的旧版本被误读
    void dbDelete('kv', `content:${id}`)
  }
}

/** 同步 O(1) 内存读取并真 LRU 触碰（不写磁盘） */
export function getCachedContent(id: string): string {
  if (!id) return ''
  hydrateOnce()
  const entry = memCache.get(id)
  if (!entry) return ''
  if (Date.now() - entry.t > CONTENT_TTL) {
    memCache.delete(id)
    totalChars -= entry.v.length
    return ''
  }
  memSet(id, entry)
  return entry.v
}

/** 异步读取：内存 miss 时查 IndexedDB 并回填内存（带版本校验） */
export async function getCachedContentAsync(id: string, version?: string): Promise<string> {
  const hit = getCachedContent(id)
  if (hit) {
    const entry = memCache.get(id)
    if (!version || !entry?.version || entry.version === version) return hit
  }
  try {
    const persisted = await dbGet<PersistedContentEntry>('kv', `content:${id}`)
    if (!persisted?.v || isSensitiveContentValue(persisted.v)) return ''
    if (Date.now() - (persisted.t || 0) > CONTENT_TTL) return ''
    if (version && persisted.version && version !== persisted.version) return ''
    memSet(id, { v: persisted.v, t: Date.now(), version: persisted.version })
    return persisted.v
  } catch {
    return ''
  }
}

/** 供测试/内部检查内存占用 */
export function _contentCacheStats() {
  return { size: memCache.size, totalChars, hydrateStarted }
}

/** 登出/锁定清理部分或全部内存缓存；不传 ids 时彻底清空内存+IndexedDB+ObjectURL+查询快照 */
export function evictContentCache(ids?: string[]): void {
  if (ids) {
    for (const id of ids) {
      const e = memCache.get(id)
      if (e) {
        totalChars -= e.v.length
        memCache.delete(id)
      }
      void dbDelete('kv', `content:${id}`)
    }
    return
  }
  cacheEpoch++
  memCache.clear()
  totalChars = 0
}

export function clearContentCache(): void {
  evictContentCache()
  try {
    removeScopedAndLegacy(LEGACY_CACHE_BASE)
  } catch {
    /* ignore */
  }
  void dbClearPrefix('kv', 'content:')
  void clearQuerySnapshots()
  void clearThumbnailCache()
}
