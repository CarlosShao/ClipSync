// === 剪贴板上传（文本 / 图片 / 文件）与离线兜底 ===
import { api, apiForm } from '@/api/client'
import * as tauri from '@/lib/tauri'
import { useI18n } from '@/composables/useI18n'
import { useSonner } from '@/composables/useSonner'
import { enqueue } from '@/utils/offlineQueue'
import { logger } from '@/utils/logger'
import { CHUNK_SIZE, chunkedUpload } from '@/utils/chunkedUpload'
import {
  items,
  recentUploadHashes,
  HASH_TTL,
  totalItems,
  mainTotalItems,
  currentView,
  markRecentArrival,
  type ClipItem,
} from './clipboardState'
import { cacheContent } from './clipboardCache'
import { trimToMaxHistory } from './clipboardLoad'
import { useConfigStore } from '@/stores/configStore'
import { usePlanLimits } from '@/composables/usePlanLimits'
import { handleQuotaResponse } from './useUploadLimitNotice'
import {
  e2eEnabled,
  tryEncryptText,
  tryEncryptBytes,
  e2eEnsureKeypair,
  E2E_FILE_MAX_BYTES,
  E2E_PREVIEW_PLACEHOLDER,
  type E2eUploadPayload,
} from '@/utils/e2eCrypto'

const { t, tf } = useI18n()
const toast = useSonner()

export function simpleHash(s: string): string {
  let hash = 0
  for (let i = 0; i < s.length; i++) {
    hash = (hash << 5) - hash + s.charCodeAt(i)
    hash |= 0
  }
  return hash.toString(36)
}

import { sha256DataUrl as computeDataUrlSha256 } from '@/utils/hash'

/**
 * SHA-256 hex of the *decoded bytes* of a data URL. Used as the canonical
 * image dedup key so it matches the same image pasted into the AI chat.
 * We hash the ORIGINAL data URL, not the resized upload payload.
 */
export async function sha256DataUrl(dataUrl: string): Promise<string | null> {
  try {
    const hash = await computeDataUrlSha256(dataUrl)
    return hash || null
  } catch (e) {
    console.warn('[clipboardUpload] sha256DataUrl failed', e)
    return null
  }
}

/** Try API call; on network failure, enqueue for later sync. */
export async function apiOrEnqueue(
  method: string,
  path: string,
  body: any,
  offlineType: 'create' | 'delete',
  offlinePayload: any,
) {
  try {
    const res = await api(method, path, body)
    if (res.ok) return res
    // status === 0 表示 fetch 抛错（断网 / CORS / DNS 失败），需要入队离线同步。
    // 4xx/5xx 属于服务端业务错误，不入队。
    if (res.status === 0) {
      const msg = String(res.error || 'network error')
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('offline')) {
        console.warn(`[Clipboard] Network unavailable, enqueueing ${offlineType}`)
        enqueue({ type: offlineType, payload: offlinePayload })
      }
    }
    return res
  } catch (e: any) {
    const msg = String(e?.message || e)
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('offline')) {
      console.warn(`[Clipboard] Network unavailable, enqueueing ${offlineType}`)
      enqueue({ type: offlineType, payload: offlinePayload })
    }
    return { ok: false, status: 0, error: msg }
  }
}

/** Resize image if longest edge exceeds maxPx. Returns original dataUrl if already small enough. */
export function resizeImageIfNeeded(dataUrl: string, maxPx = 1080): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const w = img.naturalWidth
      const h = img.naturalHeight
      const longest = Math.max(w, h)
      if (longest <= maxPx) {
        resolve(dataUrl)
        return
      }
      const scale = maxPx / longest
      const nw = Math.round(w * scale)
      const nh = Math.round(h * scale)
      const canvas = document.createElement('canvas')
      canvas.width = nw
      canvas.height = nh
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(dataUrl)
        return
      }
      ctx.drawImage(img, 0, 0, nw, nh)
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => resolve(dataUrl)
    img.src = dataUrl
  })
}

/** 读取 data URL 的 MIME（用于上传 payload 的 mimeType，避免压缩后类型与声明不符）。 */
export function dataUrlMime(dataUrl: string, fallback = 'image/png'): string {
  const m = /^data:([^;,]+)/.exec(dataUrl || '')
  return m ? m[1] : fallback
}

/** 图片压缩开关（configStore.imageCompress）。只在调用时才取 store，避免模块级循环依赖。 */
function imageCompressEnabled(): boolean {
  try {
    return useConfigStore().imageCompress === true
  } catch {
    return false
  }
}

/**
 * 上传前的图片预处理，消费「图片压缩」设置（B8③）：
 * - 开：等比缩到最长边 1080 后以 webp/0.8 重编码（保留 alpha，体积显著下降）
 * - 关：仅在超尺寸时等比缩放，不重编码（保持原始编码与画质）
 * 注意：返回的 data URL 只用于上传；imageHash 仍按**原始**字节计算，
 * 保证服务端去重与「同一张图粘贴进 AI 聊天」的哈希一致。
 */
export async function prepareImageForUpload(dataUrl: string, maxPx = 1080): Promise<string> {
  const resized = await resizeImageIfNeeded(dataUrl, maxPx)
  if (!imageCompressEnabled()) return resized
  try {
    const quality = 0.8
    const compressed = await reencodeDataUrl(resized, 'image/webp', quality)
    // 极端情况下（编码失败 / 压缩后反而更大）退回缩放结果，绝不上传坏图
    if (!compressed || compressed.length > resized.length) return resized
    return compressed
  } catch {
    return resized
  }
}

function reencodeDataUrl(dataUrl: string, mime: string, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('canvas unavailable'))
          return
        }
        ctx.drawImage(img, 0, 0)
        resolve(canvas.toDataURL(mime, quality))
      } catch (e) {
        reject(e)
      }
    }
    img.onerror = () => reject(new Error('image decode failed'))
    img.src = dataUrl
  })
}

// 文本同步大小上限：比后端 express.json 的 10MB 小 1MB 留余量，避免 413 Payload Too Large
const MAX_TEXT_UPLOAD_SIZE = 9 * 1024 * 1024

// 富文本捕获（Windows "HTML Format"）上限：html 超 2MB 时丢弃只留纯文本，
// 防止 metadata.html 拖垮请求体（后端 express.json 10MB 上限）与 DB 行体积。
const CAPTURED_HTML_LIMIT = 2 * 1024 * 1024

// === 跨设备文件自动同步路由阈值（F1.1 + F1.4，D1/D3 缺陷修复）===
// 所有文件（文本 / 二进制统一，不再区分）：
//   ≤10MB → multipart 直传 POST /api/media/file（files 字段批量，一次请求建 1 条目，
//           服务端落盘 + 自建剪贴板条目 + WS 广播，前端不再 POST /api/clipboard 造重复条目）；
//   >10MB（单文件）→ 先建条目（localOnly:true），再 chunkedUpload 分片上传，
//           complete 请求带 clipboardItemId 让服务端 S2 UPDATE 该条目并广播（条目转正）；
//   多文件批次中含 >10MB 文件 → v1 收窄：整批不上传，localOnly 兜底 + 提示。
// 文本文件不再把正文明文塞进 contentEncrypted（D1 修复）：跨设备文本预览改走
// GET /api/media/:id/text-preview（服务端已把 text/* 前 4KB 写入 content_preview）。
// 本阈值为前端路由常量（与服务端 multipart 上限一致），全套餐等级一致，非套餐阈值。
export const FILE_MULTIPART_UPLOAD_LIMIT = 10 * 1024 * 1024

/** 从文件名扩展名猜 MIME（剪贴板捕获的文件没有 File.type，只能按扩展名推断）。 */
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  rar: 'application/x-rar-compressed',
  '7z': 'application/x-7z-compressed',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  apk: 'application/vnd.android.package-archive',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/javascript',
  py: 'text/x-python',
  java: 'text/x-java-source',
  c: 'text/plain',
  cpp: 'text/plain',
  h: 'text/plain',
  go: 'text/plain',
  rs: 'text/plain',
  sh: 'text/x-sh',
  sql: 'application/sql',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
}

export function guessMimeFromName(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name || '')
  const ext = m ? m[1].toLowerCase() : ''
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

/** base64 → 字节（data URL 走 fetch 解码，避免逐字符循环解码 10MB 级字符串）。 */
async function base64ToBytes(b64: string): Promise<Uint8Array> {
  const res = await fetch(`data:application/octet-stream;base64,${b64}`)
  return new Uint8Array(await res.arrayBuffer())
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const DEVICE_ID_KEY = 'clipsync-device-id'

function guessPlatform(): string {
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('win')) return 'windows'
  if (ua.includes('mac')) return 'macos'
  if (ua.includes('linux')) return 'linux'
  return 'windows'
}

/**
 * 确保本地已缓存当前设备的 deviceId。
 * 离线队列里的 create payload 必须带有效的 deviceId，否则恢复网络后 flush 会 404。
 * 因此登录成功 / 应用启动时就要把 deviceId 准备好，不能等第一次上传时才现取。
 */
/** B6：确保本机 E2E 密钥对已生成并返回公钥（非 Tauri/失败返回 null，不阻塞注册） */
async function ensureLocalPublicKey(): Promise<string | null> {
  try {
    return await e2eEnsureKeypair()
  } catch (e) {
    console.warn('[E2E] ensure keypair failed (non-Tauri env?)', e)
    return null
  }
}

export async function ensureDeviceId(): Promise<string | null> {
  let deviceId = localStorage.getItem(DEVICE_ID_KEY)
  if (deviceId) return deviceId

  try {
    // 先尝试拉取已有设备
    const devRes = await api('GET', '/api/devices')
    const devList = devRes.data?.devices || devRes.data
    if (devRes.ok && Array.isArray(devList) && devList.length > 0) {
      deviceId = devList[0].id || devList[0].device_id
      if (deviceId) {
        localStorage.setItem(DEVICE_ID_KEY, deviceId)
        // B6：老设备一次性回填公钥（注册早于 E2E 上线的设备行没有 public_key）
        const first = devList[0]
        if (!(typeof first?.public_key === 'string' && first.public_key)) {
          const pub = await ensureLocalPublicKey()
          if (pub) {
            void api('PUT', `/api/devices/${deviceId}`, { publicKey: pub }).catch(() => {})
          }
        }
        return deviceId
      }
    }
  } catch {
    /* ignore, try register */
  }

  // 没有已有设备：注册本机
  try {
    const platform = guessPlatform()
    // B6：注册即携带本机 E2E 公钥（服务端 B2 已支持），其他设备才能把本机纳入收件人
    const pub = await ensureLocalPublicKey()
    const registerRes = await api('POST', '/api/devices', {
      deviceName: 'Desktop',
      deviceType: 'desktop',
      platform,
      platformVersion: '',
      appVersion: '0.1.0',
      ...(pub ? { publicKey: pub } : {}),
    })
    if (registerRes.ok && registerRes.data?.id) {
      const did = registerRes.data.id
      localStorage.setItem(DEVICE_ID_KEY, did)
      return did
    }
    // 设备名冲突时后端返回 409 并带已有 deviceId
    if (registerRes.status === 409 && registerRes.data?.deviceId) {
      const did = registerRes.data.deviceId
      localStorage.setItem(DEVICE_ID_KEY, did)
      return did
    }
  } catch {
    /* ignore */
  }

  console.warn('[Clipboard] Failed to ensure deviceId')
  return null
}

export async function uploadToServer(
  content: string,
  type: ClipItem['type'] = 'text',
  html?: string,
): Promise<boolean> {
  const hash = simpleHash(content)
  if (recentUploadHashes.has(hash) && Date.now() - (recentUploadHashes.get(hash) || 0) < HASH_TTL) return false
  recentUploadHashes.set(hash, Date.now())

  // 超大文本提前拒绝，避免卡主线程 + 413 异常被闷掉
  if (content.length > MAX_TEXT_UPLOAD_SIZE) {
    console.warn('[Clipboard] text too large, skipping upload:', content.length)
    toast.show(t('text_too_large', { n: Math.round(MAX_TEXT_UPLOAD_SIZE / 1024 / 1024) }), 'warning')
    return false
  }

  // 立即添加到本地列表（乐观更新）
  // 归档视图下跳过乐观插入：新条目未归档，不应出现在归档列表中
  const isArchiveView = currentView.value === 'archive'
  const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  // 富文本增强：捕获到 HTML 片段时随条目放入 metadata.html（超限丢弃，只留纯文本）
  const keptHtml = html && html.length > 0 && html.length <= CAPTURED_HTML_LIMIT ? html : undefined
  if (!isArchiveView) {
    items.value.unshift({
      id: localId,
      type,
      content,
      source: 'Desktop',
      timestamp: Date.now(),
      selected: false,
      ...(keptHtml ? { metadata: { html: keptHtml } } : {}),
    })
    markRecentArrival(localId)
    // 同步即时更新顶部计数：乐观插入即 +1（刷新时 loadClipboardItems 会用服务器真实
    // total 重设，自动纠正，不会重复计数）。否则同步后数字要等刷新/加载更多才变化。
    totalItems.value += 1
    mainTotalItems.value += 1
    trimToMaxHistory()
  }
  // 获取设备ID
  const deviceId = await ensureDeviceId()
  if (!deviceId) {
    console.warn('[Clipboard] uploadToServer: no deviceId, dropping text')
    if (!isArchiveView) {
      items.value = items.value.filter((i) => i.id !== localId)
      totalItems.value = Math.max(0, totalItems.value - 1)
      mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
    }
    return false
  }
  // B6：E2E 开启且收件人公钥可得 → 密文入库 + [E2E] 占位；无收件人回退明文（协议 §5）；
  // Rust 原语失败 fail-closed——中止发送，绝不把用户要加密的内容按明文发出。
  let e2e: E2eUploadPayload | null = null
  if (e2eEnabled.value) {
    try {
      e2e = await tryEncryptText(content)
    } catch (err) {
      console.warn('[E2E] text encrypt failed, abort upload', err)
      toast.show(tf('e2e_encrypt_failed', '端到端加密失败，本次内容未发送'), 'error')
      if (!isArchiveView) {
        items.value = items.value.filter((i) => i.id !== localId)
        totalItems.value = Math.max(0, totalItems.value - 1)
        mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
      }
      return false
    }
  }
  const uploadPayload: Record<string, any> = {
    content: e2e ? e2e.contentEncrypted : content,
    contentEncrypted: e2e ? e2e.contentEncrypted : content,
    sourceDeviceId: deviceId,
    contentType: type,
    contentPreview: e2e ? e2e.contentPreview : content.slice(0, 5000),
    contentSize: e2e ? e2e.contentEncrypted.length : content.length,
  }
  if (e2e) uploadPayload.metadata = { e2e: e2e.e2e, ...(keptHtml ? { html: keptHtml } : {}) }
  else if (keptHtml) uploadPayload.metadata = { html: keptHtml }
  try {
    const res = await apiOrEnqueue('POST', '/api/clipboard', uploadPayload, 'create', uploadPayload)
    // 上传成功后：用服务器返回的 id 替换本地临时 id，并缓存内容
    if (res.ok && res.data?.id) {
      const localItem = items.value.find((i) => i.id === localId)
      if (localItem) {
        localItem.id = res.data.id
        cacheContent(res.data.id, content)
      }
      return true
    }
    // 上传失败：从本地列表移除乐观项，避免残留脏数据，并回滚计数
    if (!isArchiveView) {
      items.value = items.value.filter((i) => i.id !== localId)
      totalItems.value = Math.max(0, totalItems.value - 1)
      mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
    }
    if (res.status === 413) {
      toast.show(t('text_too_large', { n: Math.round(MAX_TEXT_UPLOAD_SIZE / 1024 / 1024) }), 'warning')
    } else {
      toast.show(t('text_upload_failed') + (res.error ? `: ${res.error}` : ''), 'error')
    }
  } catch (e: any) {
    // 网络/未知异常：同样移除乐观项并提示，回滚计数
    if (!isArchiveView) {
      items.value = items.value.filter((i) => i.id !== localId)
      totalItems.value = Math.max(0, totalItems.value - 1)
      mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
    }
    toast.show(t('text_upload_failed') + (e?.message ? `: ${e.message}` : ''), 'error')
  }
  return false
}

export async function uploadImageToServer(dataUrl: string, contentHash?: string) {
  // Dedup by FULL-CONTENT hash, NOT a 200-char prefix. Two screenshots of the same
  // window have identical PNG file headers and identical first compressed bytes, so a
  // prefix key collides and silently drops every subsequent screenshot within 30s.
  // Prefer the Rust FNV content hash (passed through from the clipboard monitor);
  // fall back to a full string hash when it is unavailable.
  const dedupKey = contentHash && contentHash.length > 0 ? contentHash : simpleHash(dataUrl)
  if (recentUploadHashes.has(dedupKey) && Date.now() - (recentUploadHashes.get(dedupKey) || 0) < HASH_TTL) return
  recentUploadHashes.set(dedupKey, Date.now())
  // 上传前预处理：消费「图片压缩」设置（开=重编码 0.8；关=仅超尺寸裁边）
  const resized = await prepareImageForUpload(dataUrl)
  const base64 = resized.split(',')[1]

  // 归档视图下跳过乐观插入：新条目未归档，不应出现在归档列表中
  const isArchiveView = currentView.value === 'archive'
  const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  if (!isArchiveView) {
    // 乐观更新
    items.value.unshift({
      id: localId,
      type: 'image',
      content: resized,
      preview: resized,
      source: 'Desktop',
      timestamp: Date.now(),
      selected: false,
    })
    markRecentArrival(localId)
    totalItems.value += 1
    mainTotalItems.value += 1
    trimToMaxHistory()
  }

  const deviceId = await ensureDeviceId()
  if (!deviceId) {
    console.warn('[Clipboard] uploadImageToServer: no deviceId, dropping image')
    if (!isArchiveView) {
      items.value = items.value.filter((i) => i.id !== localId)
      totalItems.value = Math.max(0, totalItems.value - 1)
      mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
    }
    return
  }
  // Hash the ORIGINAL image bytes (not the resized upload) so server-side
  // duplicate detection matches the same image when pasted into the AI chat.
  const imageHash = await sha256DataUrl(dataUrl)
  // B6：E2E 同文本路径——密文入库 + [E2E] 占位；无收件人回退明文；原语失败 fail-closed
  let e2e: E2eUploadPayload | null = null
  if (e2eEnabled.value) {
    try {
      e2e = await tryEncryptText(resized)
    } catch (err) {
      console.warn('[E2E] image encrypt failed, abort upload', err)
      toast.show(tf('e2e_encrypt_failed', '端到端加密失败，本次内容未发送'), 'error')
      if (!isArchiveView) {
        items.value = items.value.filter((i) => i.id !== localId)
        totalItems.value = Math.max(0, totalItems.value - 1)
        mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
      }
      return
    }
  }
  const uploadPayload: any = {
    contentType: 'image',
    contentEncrypted: e2e ? e2e.contentEncrypted : resized,
    sourceDeviceId: deviceId,
    // 压缩后可能是 webp，mimeType 必须跟着实际编码，不能继续写死 image/png
    mimeType: dataUrlMime(resized),
    size: e2e ? e2e.contentEncrypted.length : base64?.length || 0,
    contentPreview: e2e ? e2e.contentPreview : `[Image ${base64?.length || 0} bytes]`,
    imageHash,
  }
  if (e2e) uploadPayload.metadata = { e2e: e2e.e2e }
  const res = await apiOrEnqueue('POST', '/api/clipboard', uploadPayload, 'create', uploadPayload)
  if (res.ok && res.data?.id) {
    const localItem = items.value.find((i) => i.id === localId)
    if (localItem) {
      localItem.id = res.data.id
      cacheContent(res.data.id, dataUrl)
    }
    return
  }
  // 上传失败：从本地列表移除乐观项，避免残留脏数据，并回滚计数
  if (!isArchiveView) {
    items.value = items.value.filter((i) => i.id !== localId)
    totalItems.value = Math.max(0, totalItems.value - 1)
    mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
  }
}

/**
 * 分片读取本机文件并组装 File（>10MB 捕获文件的分片上传桥，D1）。
 * read_file_content_base64 硬上限 10MB，大文件必须经 read_file_range_base64
 * 按 CHUNK_SIZE 切片读取；每次解码后立即释放 base64 字符串，
 * 全程最多持有「整份文件字节 + 一份 base64 切片」的内存。
 */
async function readFileAsFile(path: string, fileName: string, mime: string, size: number): Promise<File> {
  const parts: BlobPart[] = []
  for (let start = 0; start < size; start += CHUNK_SIZE) {
    const len = Math.min(CHUNK_SIZE, size - start)
    const b64 = await tauri.readFileRangeBase64(path, start, len)
    parts.push(await base64ToBytes(b64))
  }
  return new File(parts, fileName, { type: mime })
}

export async function uploadFileToServer(payload: string) {
  const hash = simpleHash(payload)
  if (recentUploadHashes.has(hash) && Date.now() - (recentUploadHashes.get(hash) || 0) < HASH_TTL) {
    logger.debug('[Clipboard] uploadFileToServer: skip duplicate hash', hash)
    return
  }
  recentUploadHashes.set(hash, Date.now())

  // Parse file paths from payload
  let filePaths: string[]
  try {
    filePaths = JSON.parse(payload)
  } catch {
    filePaths = [payload]
  }
  const isSingleFile = filePaths.length === 1
  const isArchiveView = currentView.value === 'archive'
  const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

  const deviceId = await ensureDeviceId()

  /** 从本地列表移除乐观项并回滚计数（上传失败 / 重复时用） */
  const removeOptimistic = () => {
    if (!isArchiveView) {
      items.value = items.value.filter((i) => i.id !== localId)
      totalItems.value = Math.max(0, totalItems.value - 1)
      mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
    }
  }

  // === F1.1 + F1.4：文本/二进制统一 multipart/chunked 服务端落盘（D1/D3 修复）===
  // 逐文件探测（大小/可读性/MIME）：stat 失败时对 ≤10MB 的文件退回 base64 读判定。
  // 明文/字节读取结果只用于「判定与展示信息」，绝不作为上传正文（D1 修复：
  // 旧实现把文本正文塞 contentEncrypted、多文件直接 localOnly）。
  interface FileProbe {
    path: string
    name: string
    ext: string
    mime: string
    size: number
    /** stat 失败时读到的 base64（仅 ≤10MB 才会成功），上传时复用避免二次读盘 */
    b64?: string
  }
  const probes: FileProbe[] = []
  for (const p of filePaths) {
    const name = p.split(/[/\\]/).pop() || p || 'Unknown'
    const extMatch = /\.([A-Za-z0-9]+)$/.exec(name)
    const ext = extMatch ? extMatch[1].toLowerCase() : ''
    const mime = guessMimeFromName(name)
    let size = -1
    let b64 = ''
    try {
      size = await tauri.getFileSize(p)
    } catch {
      logger.debug('[Clipboard] get_file_size failed', name)
    }
    if (size < 0) {
      try {
        b64 = await tauri.readFileContentBase64(p)
        if (b64) size = Math.floor((b64.length * 3) / 4)
      } catch {
        logger.debug('[Clipboard] file probe read failed, treat as unreadable', name)
      }
    }
    probes.push({ path: p, name, ext, mime, size, ...(b64 ? { b64 } : {}) })
  }
  const unreadable = probes.filter((f) => f.size < 0)
  const known = probes.filter((f) => f.size >= 0)
  const totalSize = known.reduce((s, f) => s + f.size, 0)
  const firstName = probes[0]?.name || 'Unknown'
  const firstMime = probes[0]?.mime || 'application/octet-stream'

  // 统一 metadata（对齐消费方契约）：上传成功后条目 localOnly=false；
  // 本地乐观项在上传完成前也标 localOnly=true。本地路径只放 metadata.paths
  //（仅本机预览/还原用途，F4 降级判定），绝不放 content（避免手机端把
  // content 探测成本机路径而隐藏下载入口）。
  const baseMeta: Record<string, any> = {
    originalName: firstName,
    mimeType: firstMime,
    extension: probes[0]?.ext || '',
    fileSize: Math.max(0, totalSize),
    source: 'auto-sync',
    paths: filePaths,
    localOnly: true,
    fileEncoding: 'server',
  }
  // 展示 JSON：单文件沿用 {name,size,type}（+serverFilename），多文件为
  // {name, files:[{name,size,mimeType}], totalSize, totalCount}（F1.4 契约）。
  // 服务端响应回来后再用 res.files / res.filename 修正 fileId/filename。
  const displayJsonSingle = JSON.stringify({
    name: firstName,
    size: formatBytes(Math.max(0, totalSize)),
    type: firstMime,
  })
  const displayJsonMulti = JSON.stringify({
    name: firstName,
    files: known.map((f) => ({ name: f.name, size: formatBytes(Math.max(0, f.size)), mimeType: f.mime })),
    totalSize: formatBytes(Math.max(0, totalSize)),
    totalCount: probes.length,
  })
  const displayContent = isSingleFile ? displayJsonSingle : displayJsonMulti

  // 乐观插入
  if (!isArchiveView) {
    items.value.unshift({
      id: localId,
      type: 'file',
      content: displayContent,
      source: 'Desktop',
      timestamp: Date.now(),
      selected: false,
      metadata: { ...baseMeta },
    })
    markRecentArrival(localId)
    totalItems.value += 1
    mainTotalItems.value += 1
    trimToMaxHistory()
  }

  if (!deviceId) {
    console.warn('[Clipboard] uploadFileToServer: no deviceId, dropping file')
    removeOptimistic()
    return
  }

  /** 建一条 localOnly:true 的占位条目（读不到 / 超套餐 / 批次含大文件 / 上传失败兜底共用）。 */
  const createLocalOnlyEntry = async () => {
    const uploadPayload = {
      contentType: 'file',
      content: displayContent,
      contentEncrypted: displayContent,
      sourceDeviceId: deviceId,
      contentPreview: firstName,
      contentSize: Math.max(0, totalSize),
      metadata: { ...baseMeta },
    }
    const res = await apiOrEnqueue('POST', '/api/clipboard', uploadPayload, 'create', uploadPayload)
    if (res.ok && res.data?.id) {
      const localItem = items.value.find((i) => i.id === localId)
      if (res.data.duplicate) {
        // 服务端 5 分钟窗口判定重复：移除本地乐观项，避免两条同名记录
        removeOptimistic()
      } else if (localItem) {
        localItem.id = res.data.id
        cacheContent(res.data.id, displayContent)
      }
      return
    }
    removeOptimistic()
  }

  // ---- B6：单文件 chunked 上传助手（原 ④ 大文件分支与 E2E 加密路径共用） ----
  // 自建乐观条目 → 建服务端条目 → 分片上传（e2eEnc 非空时上传密文字节并在 metadata 带信封）→ 转正。
  // e2eEnc 在调用方完成加密（失败 fail-closed 不进这里），null=按明文字节上传。
  async function chunkedFileUpload(
    f: FileProbe,
    deviceId: string,
    isArchiveView: boolean,
    e2eEnc: { e2e: import('@/utils/e2eCrypto').E2eEnvelope; ciphertext: Uint8Array } | null,
  ): Promise<void> {
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const meta: Record<string, any> = {
      originalName: f.name,
      mimeType: f.mime,
      extension: f.ext,
      fileSize: f.size,
      source: 'auto-sync',
      paths: [f.path],
      localOnly: true,
      fileEncoding: 'server',
      ...(e2eEnc ? { e2e: e2eEnc.e2e } : {}),
    }
    const displayJson = JSON.stringify({ name: f.name, size: formatBytes(f.size), type: f.mime })
    if (!isArchiveView) {
      items.value.unshift({
        id: localId,
        type: 'file',
        content: displayJson,
        source: 'Desktop',
        timestamp: Date.now(),
        selected: false,
        metadata: { ...meta },
      })
      markRecentArrival(localId)
      totalItems.value += 1
      mainTotalItems.value += 1
      trimToMaxHistory()
    }
    const removeOne = () => {
      if (!isArchiveView) {
        items.value = items.value.filter((i) => i.id !== localId)
        totalItems.value = Math.max(0, totalItems.value - 1)
        mainTotalItems.value = Math.max(0, mainTotalItems.value - 1)
      }
    }
    const entryPayload = {
      contentType: 'file',
      content: displayJson,
      contentEncrypted: displayJson,
      sourceDeviceId: deviceId,
      contentPreview: e2eEnc ? E2E_PREVIEW_PLACEHOLDER : f.name,
      contentSize: f.size,
      metadata: meta,
    }
    const createRes = await api('POST', '/api/clipboard', entryPayload)
    if (!createRes.ok || !createRes.data?.id) {
      removeOne()
      toast.show(`${f.name}: ${createRes.error || t('upload_fail')}`, 'error')
      return
    }
    if (createRes.data.duplicate) {
      removeOne()
      return
    }
    const serverId: string = createRes.data.id
    const localItem = items.value.find((i) => i.id === localId)
    if (localItem) {
      localItem.id = serverId
      cacheContent(serverId, displayJson)
    }
    try {
      // E2E：上传体是密文字节（服务端磁盘只见密文）；明文路径维持分片读盘组装
      const file = e2eEnc
        ? new File([e2eEnc.ciphertext as BlobPart], f.name, { type: f.mime })
        : await readFileAsFile(f.path, f.name, f.mime, f.size)
      await chunkedUpload(
        file,
        (progress) => {
          const it = items.value.find((x) => x.id === serverId)
          if (it && !progress.done) it.content = `${f.name} (${progress.percent}%)`
        },
        undefined,
        { clipboardItemId: serverId },
      )
      const fin = items.value.find((x) => x.id === serverId)
      if (fin) {
        fin.content = displayJson
        fin.metadata = { ...meta, localOnly: false }
      }
    } catch (e: any) {
      console.warn('[Clipboard] chunked upload failed, entry stays localOnly', f.name, e?.message || e)
      if (await handleQuotaResponse(e, { fileName: f.name, sizeBytes: f.size })) return
      toast.show(`${f.name}: ${e?.message || t('upload_fail')}`, 'error')
    }
  }

  /** E2E 单文件加密 + chunked 上传；返回 false = 加密失败已 fail-closed 跳过该文件 */
  async function encryptAndUploadFile(f: FileProbe, devId: string, isArchiveView: boolean): Promise<boolean> {
    try {
      const raw = await readFileAsFile(f.path, f.name, f.mime, f.size)
      const bytes = new Uint8Array(await raw.arrayBuffer())
      let enc: Awaited<ReturnType<typeof tryEncryptBytes>> = null
      try {
        enc = await tryEncryptBytes(bytes)
      } catch (err) {
        console.warn('[E2E] file encrypt failed, abort this file', f.name, err)
        toast.show(`${f.name}: ${tf('e2e_encrypt_failed', '端到端加密失败，本次内容未发送')}`, 'error')
        return false
      }
      // enc=null = 无收件人公钥：按协议 §5 回退明文（内容仍加密缺失，但这是约定的可用性降级）
      await chunkedFileUpload(f, devId, isArchiveView, enc)
      return true
    } catch (e: any) {
      console.warn('[E2E] file read/encrypt failed', f.name, e?.message || e)
      toast.show(`${f.name}: ${e?.message || t('upload_fail')}`, 'error')
      return false
    }
  }

  // ---- 路由决策（v1）----
  // ① 有读不到/大小未知的文件 → localOnly 兜底（与旧二进制分支同口径）
  if (unreadable.length > 0) {
    console.warn('[Clipboard] some files unreadable, local only:', unreadable.map((f) => f.name).join(', '))
    await createLocalOnlyEntry()
    return
  }

  // ② 套餐限制（后端下发，F0.4）：任一文件超限或批量总大小超限 → localOnly + 提示
  //    （禁硬编码阈值，唯一来源 usePlanLimits）
  const plan = usePlanLimits()
  const planLimit = await plan.getMaxUploadBytes()
  // L2：套餐数据来自兜底默认值（/api/subscriptions/current 拉取失败）时不做客户端预拦截
  // —— 兜底 20MB 会把 Pro 用户 20-128MB 的合法文件误标 localOnly；放行交服务端权威校验，
  // 413 由 handleQuotaResponse 走完整提示链路（multipart/chunked 均已接入）。
  if (!plan.isPlanLimitsFallback()) {
    const overLimit = probes.find((f) => f.size > planLimit)
    if (overLimit || totalSize > planLimit) {
      const sizeStr = formatBytes(overLimit ? overLimit.size : totalSize)
      const maxMb = Math.round(planLimit / 1024 / 1024)
      console.warn('[Clipboard] upload exceeds plan limit, local only', overLimit?.name, sizeStr, planLimit)
      toast.show(
        `${overLimit ? `${overLimit.name}: ` : ''}${t('file_exceeds_plan', { size: sizeStr, limit: `${maxMb}MB`, plan: '' })}`,
        'error',
      )
      await createLocalOnlyEntry()
      return
    }
  }

  // ---- B6 E2E 路由：放在 ① unreadable 与 ② 套餐预检之后——读不到/超套餐的文件先被拦下，
  // 开关开启时文件绝不走服务端建条目的 multipart 路径（服务端无法把信封挂上条目）。
  if (e2eEnabled.value) {
    if (!isSingleFile) {
      // 多文件批次：逐文件加密各自成条目；超上限文件提示后明文回退
      removeOptimistic()
      for (const f of probes) {
        if (f.size > E2E_FILE_MAX_BYTES) {
          toast.show(
            `${f.name}: ${tf('e2e_file_too_large_fallback', '文件超过端到端加密大小上限，已按明文发送')}`,
            'warning',
          )
          await chunkedFileUpload(f, deviceId, isArchiveView, null)
          continue
        }
        await encryptAndUploadFile(f, deviceId, isArchiveView)
      }
      return
    }
    if (probes[0].size <= E2E_FILE_MAX_BYTES) {
      removeOptimistic()
      await encryptAndUploadFile(probes[0], deviceId, isArchiveView)
      return
    }
    // 单文件超 E2E 上限：提示后落回下方原明文路径（③/④ chunked 明文）
    toast.show(tf('e2e_file_too_large_fallback', '文件超过端到端加密大小上限，已按明文发送'), 'warning')
  }

  const oversize = probes.find((f) => f.size > FILE_MULTIPART_UPLOAD_LIMIT)
  if (oversize && !isSingleFile) {
    // ③ v1 收窄（D3 解除多文件 localOnly 后的唯一保留限制）：批次中含 >10MB 文件时
    //    该文件走不了 multipart，拆批会让一次复制产生多条目 —— 整批 localOnly + 明确提示
    toast.show(t('file_multi_oversize', { n: FILE_MULTIPART_UPLOAD_LIMIT / 1024 / 1024 }), 'warning')
    await createLocalOnlyEntry()
    return
  }

  if (oversize && isSingleFile) {
    // ④ 单文件 >10MB（含文本文件，F1.1 统一落盘）：两步 chunked，协议不变（S2 契约）
    //    ① POST /api/clipboard 创建条目（localOnly:true）
    //    ② chunkedUpload 分片上传，complete body 附 clipboardItemId —— 条目转正
    const f = probes[0]
    const entryMeta: Record<string, any> = { ...baseMeta, fileSize: f.size }
    const entryPayload = {
      contentType: 'file',
      content: displayJsonSingle,
      contentEncrypted: displayJsonSingle,
      sourceDeviceId: deviceId,
      contentPreview: f.name,
      contentSize: f.size,
      metadata: entryMeta,
    }
    const createRes = await api('POST', '/api/clipboard', entryPayload)
    if (!createRes.ok || !createRes.data?.id) {
      removeOptimistic()
      toast.show(`${f.name}: ${createRes.error || t('upload_fail')}`, 'error')
      return
    }
    if (createRes.data.duplicate) {
      removeOptimistic()
      return
    }
    const serverId: string = createRes.data.id
    const localItem = items.value.find((i) => i.id === localId)
    if (localItem) {
      localItem.id = serverId
      cacheContent(serverId, displayJsonSingle)
    }
    try {
      const file = await readFileAsFile(f.path, f.name, f.mime, f.size)
      await chunkedUpload(
        file,
        (progress) => {
          // 进度只写本地条目内容；服务端条目的 PUT metadata 白名单不含 uploadProgress，
          // 逐片 PUT 既会被白名单丢弃又打爆接口（设计第 6 条按此省略，见交付报告）
          const it = items.value.find((x) => x.id === serverId)
          if (it && !progress.done) it.content = `${f.name} (${progress.percent}%)`
        },
        undefined,
        { clipboardItemId: serverId },
      )
      // 完成：本地条目转正（权威状态由服务端 S2 广播 + WS refresh 到达后重建）
      const fin = items.value.find((x) => x.id === serverId)
      if (fin) {
        fin.content = displayJsonSingle
        fin.metadata = { ...entryMeta, localOnly: false }
      }
    } catch (e: any) {
      // 分片失败：服务端条目保持 localOnly:true（占位与实际状态一致），提示后不再重试
      console.warn('[Clipboard] chunked upload failed, entry stays localOnly', f.name, e?.message || e)
      // F3.1：分片 init 413（套餐限制）→ 升级引导 toast（24h 节流）。init 在建条目之后，
      // 条目已是 localOnly:true 占位，跳过通用 upload_fail 即可
      if (await handleQuotaResponse(e, { fileName: f.name, sizeBytes: f.size })) return
      toast.show(`${f.name}: ${e?.message || t('upload_fail')}`, 'error')
    }
    return
  }

  // ⑤ 统一 multipart：单文件 ≤10MB 或全部 ≤10MB 的多文件批次（F1.4）——
  //    一律发 files 字段（多文件多 entry，单文件单 entry），一次请求建 1 个条目。
  //    服务端 media.js 落盘后自建剪贴板条目并 WS 广播 new_clipboard，
  //    因此这里绝不 POST /api/clipboard —— 重复创建会造出第二条同名条目。
  let quotaHandled = false
  try {
    const formData = new FormData()
    for (const f of probes) {
      const b64 = f.b64 || (await tauri.readFileContentBase64(f.path))
      const bytes = await base64ToBytes(b64)
      formData.append('files', new File([bytes], f.name, { type: f.mime }), f.name)
    }
    formData.append('sourceDeviceId', deviceId)
    // 本机绝对路径随 multipart 落进服务端 metadata.paths，上传条目与
    // localOnly 条目口径一致，均可「在资源管理器中显示」
    formData.append('paths', JSON.stringify(probes.map((f) => f.path)))
    const res = await apiForm('/api/media/file', formData)
    if (res.ok && res.data?.id) {
      const localItem = items.value.find((i) => i.id === localId)
      if (localItem) {
        localItem.id = res.data.id
        if (isSingleFile) {
          // 单文件响应兼容旧字段 filename（服务端落盘名 uuid.ext）
          localItem.content = JSON.stringify({
            name: firstName,
            size: formatBytes(totalSize),
            type: firstMime,
            serverFilename: res.data.filename || res.data.files?.[0]?.fileId || '',
          })
          localItem.metadata = { ...baseMeta, localOnly: false }
        } else {
          // 多文件响应（新）：files[] 修正展示名与落盘名 fileId；旧单文件字段忽略
          const rfiles: any[] = Array.isArray(res.data.files) ? res.data.files : []
          localItem.content = JSON.stringify({
            name: rfiles[0]?.name || firstName,
            files: rfiles.map((f) => ({
              fileId: f.fileId || f.filename || '',
              name: f.name || '',
              size: formatBytes(Number(f.size) || 0),
              mimeType: f.mimeType || '',
            })),
            totalSize: formatBytes(Number(res.data.totalSize) || totalSize),
            totalCount: Number(res.data.totalCount) || rfiles.length || probes.length,
          })
          localItem.metadata = {
            ...baseMeta,
            localOnly: false,
            files: rfiles,
            totalSize,
            totalCount: rfiles.length,
          }
        }
        cacheContent(res.data.id, localItem.content)
      }
      return
    }
    // F3.1：413 配额拒绝（body = quotaHttpBody{ code, limit, current, plan, upgradeTo }）→
    // 升级引导 toast（24h 节流）。条目仍走下方 localOnly 兜底，仅跳过通用 upload_fail；
    // 超限原因短码写入 baseMeta.limitReason，随 createLocalOnlyEntry 的 metadata 一次落服务端
    if (res.status === 413 && (await handleQuotaResponse(res, { fileName: firstName, fileCount: probes.length }))) {
      const reason = String(res.data?.code || 'UPLOAD_LIMIT')
      baseMeta.limitReason = reason
      const optimistic = items.value.find((i) => i.id === localId)
      if (optimistic) optimistic.metadata = { ...(optimistic.metadata || {}), limitReason: reason }
      quotaHandled = true
    } else {
      logger.debug('[Clipboard] media/file upload rejected:', res.status, res.error)
    }
  } catch (e: any) {
    logger.debug('[Clipboard] multipart upload failed', firstName, e?.message || e)
  }
  // 兜底：脚本扩展名被服务端过滤 / 读文件失败 / 网络错误 / 413 配额 → 建仅本机占位条目
  //（413 时升级引导已由 handleQuotaResponse 发出，这里只补条目，metadata.limitReason 随 payload 落库）
  await createLocalOnlyEntry()
  if (!quotaHandled) toast.show(`${firstName}: ${t('upload_fail')}`, 'error')
}
