// 剪贴板查询快照缓存：内存 Map + IndexedDB(kv) 双层，key 按 userId 隔离。
// 仅存可序列化摘要（不含 blob: URL、图片 base64、E2E/受保护明文全文），上限 20 key × 200 条。
import type { ClipItem } from '@/composables/clipboardState'
import { isE2eItem } from '@/utils/e2eCrypto'
import { currentUserPrefix, dbClearPrefix, dbDelete, dbGet, dbPut, dbEntries } from './clipboardDb'

export interface QuerySnapshot {
  items: ClipItem[]
  total: number
  nextCursor?: string | null
  savedAt: number
}

const MAX_QUERY_KEYS = 20
const MAX_ITEMS_PER_KEY = 200
const MAX_PREVIEW_CHARS = 500

// 内存快照与 userPrefix 绑定，userScope 变化时自然隔离
const memSnapshots = new Map<string, QuerySnapshot>()
let memScopePrefix = currentUserPrefix()

function ensureMemScope() {
  const p = currentUserPrefix()
  if (p !== memScopePrefix) {
    memSnapshots.clear()
    memScopePrefix = p
  }
}

function isSensitiveSnapshotItem(it: ClipItem): boolean {
  const m = it.metadata || {}
  return (
    isE2eItem(m) ||
    it.isProtected === true ||
    m.protected === true ||
    m.sensitive === true ||
    it.id.startsWith('local-') ||
    it.id.startsWith('text-') ||
    it.id.startsWith('img-') ||
    it.id.startsWith('file-') ||
    it.id.startsWith('browser-')
  )
}

/** 把运行时列表项裁剪为可持久化安全摘要 */
export function sanitizeSnapshotItem(it: ClipItem): ClipItem {
  const safeBase: ClipItem = {
    id: it.id,
    type: it.type,
    content: '',
    source: it.source,
    deviceName: it.deviceName,
    timestamp: it.timestamp,
    isFavorite: it.isFavorite,
    favoritedAt: it.favoritedAt,
    contentSize: it.contentSize,
    isArchived: it.isArchived,
    pinned: it.pinned,
    sourceDeviceId: it.sourceDeviceId,
    contentVersion: it.contentVersion,
    contentKind: it.contentKind,
    expiresAt: it.expiresAt ?? null,
  }
  if (it.type === 'image') {
    // 图片不存 base64 或 blob URL，也不存 OCR 之外的敏感全文；OCR 非 E2E 时保留短摘要
    safeBase.preview = ''
    safeBase.ocrText = isSensitiveSnapshotItem(it) ? undefined : (it.ocrText || '').slice(0, MAX_PREVIEW_CHARS)
    return safeBase
  }
  if (isSensitiveSnapshotItem(it)) {
    safeBase.content = it.type === 'file' ? it.content.slice(0, MAX_PREVIEW_CHARS) : ''
    safeBase.preview = ''
    return safeBase
  }
  const text = (it.content || it.preview || '').slice(0, MAX_PREVIEW_CHARS)
  safeBase.content = text
  safeBase.preview = text
  return safeBase
}

export function getMemorySnapshot(key: string): QuerySnapshot | undefined {
  ensureMemScope()
  return memSnapshots.get(key)
}

export function saveQuerySnapshot(key: string, items: ClipItem[], total: number, nextCursor?: string | null): void {
  ensureMemScope()
  const snap: QuerySnapshot = {
    items: items.slice(0, MAX_ITEMS_PER_KEY).map(sanitizeSnapshotItem),
    total,
    nextCursor: nextCursor ?? null,
    savedAt: Date.now(),
  }
  memSnapshots.set(key, snap)
  // 淘汰最久未写入的 query key
  while (memSnapshots.size > MAX_QUERY_KEYS) {
    const oldest = memSnapshots.keys().next().value
    if (!oldest) break
    memSnapshots.delete(oldest)
  }
  void prunePersistedSnapshots(key, snap)
}

async function prunePersistedSnapshots(currentKey: string, currentSnap: QuerySnapshot): Promise<void> {
  await dbPut('kv', `snap:${currentKey}`, currentSnap)
  const all = await dbEntries<QuerySnapshot>('kv', 'snap:')
  if (all.length <= MAX_QUERY_KEYS) return
  all.sort((a, b) => (a[1].savedAt || 0) - (b[1].savedAt || 0))
  for (const [k] of all.slice(0, all.length - MAX_QUERY_KEYS)) {
    if (k !== `snap:${currentKey}`) await dbDelete('kv', k)
  }
}

export async function loadPersistedSnapshot(key: string, timeoutMs = 80): Promise<QuerySnapshot | null> {
  ensureMemScope()
  const hit = memSnapshots.get(key)
  if (hit) return hit
  const timer = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
  const found = await Promise.race([dbGet<QuerySnapshot>('kv', `snap:${key}`), timer])
  if (found && Array.isArray(found.items) && found.items.length > 0) {
    memSnapshots.set(key, found)
    return found
  }
  return null
}

/** 保存设备快照（按用户隔离） */
export function saveDevicesSnapshot(devices: Array<{ id: string; name: string; platform?: string }>) {
  void dbPut('kv', 'devices', { devices, savedAt: Date.now() })
}

export function clearMemoryQuerySnapshots(): void {
  memSnapshots.clear()
}

export async function clearQuerySnapshots(): Promise<void> {
  memSnapshots.clear()
  await dbClearPrefix('kv', 'snap:')
  await dbDelete('kv', 'devices')
}
