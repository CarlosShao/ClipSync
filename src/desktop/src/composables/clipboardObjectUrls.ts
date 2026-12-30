// === 图片 Object URL 生命周期管理（修复内存泄漏）===
// 用 id→url 映射精确跟踪每个图片条目的 blob，替换/删除/登出时释放，并与 thumbnailCache 联动清理。
import type { ClipItem } from './clipboardState'
import { releaseThumbnail, releaseAllThumbnails } from '@/services/cache/thumbnailCache'

const imageObjectUrls = new Map<string, string>()

function isBlobUrl(s: any): s is string {
  return typeof s === 'string' && s.startsWith('blob:')
}

/** 给条目设置预览图，自动回收被替换掉的旧 blob URL */
export function setItemPreview(item: ClipItem, url: string) {
  if (item.preview && isBlobUrl(item.preview) && item.preview !== url) {
    releaseThumbnail(item.id, item.preview)
    URL.revokeObjectURL(item.preview)
  }
  item.preview = url
  if (isBlobUrl(url)) {
    imageObjectUrls.set(item.id, url)
  } else if (imageObjectUrls.has(item.id)) {
    imageObjectUrls.delete(item.id)
  }
}

/** 列表即将被替换/过滤前调用：释放不再被任何条目引用的 blob URL */
export function releaseRemovedObjectUrls(nextItems: ClipItem[]) {
  const liveUrls = new Set<string>()
  for (const it of nextItems) {
    if (isBlobUrl(it.preview)) liveUrls.add(it.preview)
  }
  for (const [id, url] of imageObjectUrls) {
    if (!liveUrls.has(url)) {
      releaseThumbnail(id, url)
      URL.revokeObjectURL(url)
      imageObjectUrls.delete(id)
    }
  }
}

/** 强制释放所有图片 blob URL（切换账号 / 清空列表时调用） */
export function releaseAllObjectUrls() {
  for (const [, url] of imageObjectUrls) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* 已失效则忽略 */
    }
  }
  imageObjectUrls.clear()
  releaseAllThumbnails()
}
