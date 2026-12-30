// 原生 IndexedDB 轻封装：DB clipsync-cache v1，stores: kv / thumbs。
// 无 indexedDB（如 jsdom 单测）时自动降级内存 Map；key 统一带 u:<userId>: 前缀隔离用户。
import { getUserScope, onAnonScopeResolved } from '@/utils/userScope'

export type StoreName = 'kv' | 'thumbs'

const DB_NAME = 'clipsync-cache'
const DB_VERSION = 1
let dbPromise: Promise<IDBDatabase | null> | null = null

// 内存降级层（仅无 IndexedDB 环境使用；持久层降级时不落任何跨会话存储）
const memoryStores: Record<StoreName, Map<string, unknown>> = {
  kv: new Map(),
  thumbs: new Map(),
}

export function currentUserPrefix(): string {
  return `u:${getUserScope() || 'anon'}:`
}

export function scopedDbKey(key: string): string {
  return currentUserPrefix() + key
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv')
        if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs')
      }
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close()
        resolve(req.result)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

export async function dbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  const fullKey = scopedDbKey(key)
  const db = await openDb()
  if (!db) return memoryStores[store].get(fullKey) as T | undefined
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readonly')
      const req = tx.objectStore(store).get(fullKey)
      req.onsuccess = () => resolve(req.result as T | undefined)
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

export async function dbPut(store: StoreName, key: string, value: unknown): Promise<void> {
  const fullKey = scopedDbKey(key)
  const db = await openDb()
  if (!db) {
    memoryStores[store].set(fullKey, value)
    return
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite')
      tx.objectStore(store).put(value, fullKey)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function dbDelete(store: StoreName, key: string): Promise<void> {
  const fullKey = scopedDbKey(key)
  const db = await openDb()
  if (!db) {
    memoryStores[store].delete(fullKey)
    return
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite')
      tx.objectStore(store).delete(fullKey)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** 列出指定前缀下的所有 [key(去掉前缀), value] */
export async function dbEntries<T>(store: StoreName, keyPrefix = ''): Promise<Array<[string, T]>> {
  const prefix = scopedDbKey(keyPrefix)
  const db = await openDb()
  if (!db) {
    return [...memoryStores[store].entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, v]) => [k.slice(prefix.length), v as T])
  }
  return new Promise((resolve) => {
    try {
      const out: Array<[string, T]> = []
      const tx = db.transaction(store, 'readonly')
      const req = tx.objectStore(store).openCursor()
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) return resolve(out)
        const k = String(cur.key)
        if (k.startsWith(prefix)) out.push([k.slice(prefix.length), cur.value as T])
        cur.continue()
      }
      req.onerror = () => resolve(out)
    } catch {
      resolve([])
    }
  })
}

export async function dbClearPrefix(store: StoreName, keyPrefix = ''): Promise<void> {
  const prefix = scopedDbKey(keyPrefix)
  const db = await openDb()
  if (!db) {
    for (const k of [...memoryStores[store].keys()]) {
      if (k.startsWith(prefix)) memoryStores[store].delete(k)
    }
    return
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite')
      const req = tx.objectStore(store).openCursor()
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) return
        const k = String(cur.key)
        if (k.startsWith(prefix)) cur.delete()
        cur.continue()
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

/** 清空所有用户命名空间与匿名桶（设置页清缓存 / 登出彻底清理） */
export async function dbClearAll(store: StoreName): Promise<void> {
  memoryStores[store].clear()
  const db = await openDb()
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite')
      tx.objectStore(store).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

// 匿名期写入的快照并入解析出的用户桶（仅 ''→uid 迁移由 userScope 保证）
onAnonScopeResolved((uid) => {
  const anonPrefix = 'u:anon:'
  const userPrefix = `u:${uid}:`
  for (const store of ['kv', 'thumbs'] as StoreName[]) {
    void (async () => {
      for (const [fullKey, val] of await rawAllEntries(store)) {
        if (!fullKey.startsWith(anonPrefix)) continue
        const nextKey = userPrefix + fullKey.slice(anonPrefix.length)
        const db = await openDb()
        if (db) {
          try {
            const tx = db.transaction(store, 'readwrite')
            tx.objectStore(store).put(val, nextKey)
            tx.objectStore(store).delete(fullKey)
          } catch {
            /* ignore */
          }
        } else {
          memoryStores[store].set(nextKey, val)
          memoryStores[store].delete(fullKey)
        }
      }
    })()
  }
})

async function rawAllEntries(store: StoreName): Promise<Array<[string, unknown]>> {
  const db = await openDb()
  if (!db) return [...memoryStores[store].entries()]
  return new Promise((resolve) => {
    try {
      const out: Array<[string, unknown]> = []
      const req = db.transaction(store, 'readonly').objectStore(store).openCursor()
      req.onsuccess = () => {
        const cur = req.result
        if (!cur) return resolve(out)
        out.push([String(cur.key), cur.value])
        cur.continue()
      }
      req.onerror = () => resolve(out)
    } catch {
      resolve([])
    }
  })
}
