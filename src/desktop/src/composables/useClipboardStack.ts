import { ref } from 'vue'
import type { ClipItem } from '@/composables/useClipboard'
import { useItemPassword } from '@/composables/useItemPassword'
import { useI18n } from '@/composables/useI18n'

export const CLIPBOARD_STACK_MAX = 10

export interface ClipboardStackEntry {
  id: string
  text: string
  type: string
  sourceItem: ClipItem
}

export interface ClipboardStackOptions {
  /** 判断条目当前是否仍处于锁定/未解锁态；注入后可独立单测 */
  isLocked?: (item: ClipItem) => boolean
  /** 写系统剪贴板（默认懒取 clip.copyItem） */
  copyItem?: (item: ClipItem) => Promise<boolean>
}

function defaultIsLocked(item: ClipItem): boolean {
  try {
    const pw = useItemPassword()
    if (pw.isItemProtected(item) && !pw.isUnlocked(item.id)) return true
  } catch {
    if (item.isProtected || item.metadata?.protected === true) return true
  }
  return false
}

/**
 * 创建一份独立的内存粘贴队列（最多 10 条，绝不落 localStorage/sessionStorage）。
 * 工厂导出便于单测隔离；业务侧用 useClipboardStack() 共享单例。
 */
export function createClipboardStack(options: ClipboardStackOptions = {}) {
  const enabled = ref(false)
  const items = ref<ClipboardStackEntry[]>([])
  const cursor = ref(0)
  const collapsed = ref(false)
  const isLocked = options.isLocked ?? defaultIsLocked

  async function runCopy(item: ClipItem): Promise<boolean> {
    if (options.copyItem) return options.copyItem(item)
    const { useClipboard } = await import('@/composables/useClipboard')
    return useClipboard().copyItem(item)
  }

  function addItem(item: ClipItem): boolean {
    if (!item || !item.id || isLocked(item)) return false
    const text = String(item.content || item.preview || '').trim()
    if (!text || text === '[E2E]' || item.type === 'image' || item.type === 'file') {
      // 图片/文件走 copyItem 也可复制，但队列摘要与文本任务定位以文本/链接/颜色/代码为主；
      // 图片允许入队（用占位摘要），文件路径/文本均允许。
      if (item.type !== 'image') return false
    }
    if (items.value.some((e) => e.id === item.id)) return false
    if (items.value.some((e) => e.text === text && text)) return false

    if (items.value.length >= CLIPBOARD_STACK_MAX) {
      items.value.splice(0, 1)
      if (cursor.value > 0) cursor.value -= 1
    }
    const summary = item.type === 'image' ? text || useI18n().t('stack_image_summary', '[图片]') : text
    items.value.push({ id: item.id, text: summary, type: item.type, sourceItem: item })
    if (items.value.length === 1) cursor.value = 0
    return true
  }

  function removeAt(index: number) {
    if (index < 0 || index >= items.value.length) return
    items.value.splice(index, 1)
    if (!items.value.length) {
      cursor.value = 0
      return
    }
    if (index < cursor.value) cursor.value -= 1
    if (cursor.value >= items.value.length) cursor.value = 0
  }

  function moveCursor(index: number) {
    if (!items.value.length) {
      cursor.value = 0
      return
    }
    cursor.value = ((Math.trunc(index) % items.value.length) + items.value.length) % items.value.length
  }

  async function copyNext(opts: { advance?: boolean } = {}): Promise<{ ok: boolean; wrapped: boolean }> {
    const advance = opts.advance !== false
    const entry = items.value[cursor.value]
    if (!entry || isLocked(entry.sourceItem)) return { ok: false, wrapped: false }
    const ok = await runCopy(entry.sourceItem)
    let wrapped = false
    if (ok && advance && items.value.length > 0) {
      const next = cursor.value + 1
      if (next >= items.value.length) {
        cursor.value = 0
        wrapped = items.value.length > 1
      } else {
        cursor.value = next
      }
    }
    return { ok, wrapped }
  }

  function reset() {
    cursor.value = 0
  }

  function clear() {
    items.value = []
    cursor.value = 0
  }

  function toggle(force?: boolean) {
    enabled.value = force === undefined ? !enabled.value : force
  }

  return { enabled, items, cursor, collapsed, addItem, removeAt, moveCursor, copyNext, reset, clear, toggle }
}

export type ClipboardStack = ReturnType<typeof createClipboardStack>

let _singleton: ClipboardStack | null = null

export function useClipboardStack(): ClipboardStack {
  if (!_singleton) {
    _singleton = createClipboardStack({ isLocked: defaultIsLocked })
  }
  return _singleton
}
