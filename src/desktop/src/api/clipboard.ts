import { api } from './client'

export interface ServerClipItem {
  id: string
  type?: string
  contentType?: string
  content?: string
  contentPreview?: string
  preview?: string
  ocrText?: string
  sourceDevice?: { id?: string; name?: string }
  sourceDeviceId?: string
  deviceName?: string
  createdAt: string
  updatedAt?: string
  archived?: boolean
  isFavorite?: boolean
  metadata?: Record<string, unknown> | string
}

export function fetchClips() {
  return api<{ items: ServerClipItem[] }>('GET', '/api/clipboard')
}

export interface ClipboardChangesResponse {
  items: ServerClipItem[]
  deletedIds: string[]
  serverTime: string
  hasMore: boolean
}

/** 可选增量端点（T1）：字段不完整时返回 null，调用方回退 syncDeletions + 首页合并 */
export async function fetchClipboardChanges(since: string, limit = 100): Promise<ClipboardChangesResponse | null> {
  try {
    const res = await api<ClipboardChangesResponse>(
      'GET',
      `/api/clipboard/changes?since=${encodeURIComponent(since)}&limit=${limit}`,
    )
    if (!res.ok || !res.data) return null
    const d = res.data as any
    if (!Array.isArray(d.items) || !Array.isArray(d.deletedIds) || typeof d.serverTime !== 'string') return null
    return { items: d.items, deletedIds: d.deletedIds, serverTime: d.serverTime, hasMore: !!d.hasMore }
  } catch {
    return null
  }
}

export interface ClipboardStats {
  today: number
  yesterday: number
  week: number
  favorites: number
  pinned: number
}

/** 页头统计卡：今日/昨日/本周/收藏/置顶（服务端聚合） */
export async function getClipboardStats(): Promise<ClipboardStats | null> {
  const res = await api<ClipboardStats>('GET', '/api/clipboard/stats')
  return res.ok ? (res.data ?? null) : null
}

export function uploadClip(content: string, type: string, preview?: string) {
  return api('POST', '/api/clipboard', { content, type, preview: preview || content.slice(0, 5000) })
}

export function deleteClips(ids: string[]) {
  return api('DELETE', '/api/clipboard', { ids })
}

export function deleteClip(id: string) {
  return api(`/api/clipboard/${id}`, 'DELETE')
}

// 归档/取消归档：复用后端 PUT /api/clipboard/:id 的 archived 字段
export function setArchive(id: string, archived: boolean) {
  return api('PUT', `/api/clipboard/${id}`, { archived })
}

/** Get clipboard item content only (lightweight, for preview) */
export async function getClipboardItemContent(id: string): Promise<string | null> {
  const res = await api<{ contentEncrypted: string }>('GET', `/api/clipboard/${id}/content`)
  return res.ok ? res.data?.contentEncrypted || null : null
}

export interface FrequentItem {
  id: string
  contentType: string
  contentPreview: string
  contentSize: number
  createdAt: string
  usageCount: number
  lastUsedAt: string | null
}

/** 记录用户粘贴了某条（用于预测粘贴的智能建议）。失败静默，不阻断复制。 */
export function recordUse(id: string) {
  return api('POST', `/api/clipboard/${id}/use`)
}

/** 拉取按使用频率衰减加权排序的「热门」条目，作为智能建议候选。 */
export function fetchFrequent(limit = 3) {
  return api<{ items: FrequentItem[] }>('GET', `/api/clipboard/frequent?limit=${limit}`)
}
