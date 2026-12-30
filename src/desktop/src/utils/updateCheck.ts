// === 桌面端更新检查的本地偏好与提示判定（纯逻辑，便于单测）===
// 约定（规格 §3.4）：
//   · 启动自动检查更新开关：localStorage `clipsync-auto-check-update`，默认开启；
//   · 用户点「稍后」跳过某版本：localStorage `clipsync-update-dismissed-<version>`；
//   · forceUpdate=true 时不可跳过，始终提示。

export const AUTO_CHECK_UPDATE_KEY = 'clipsync-auto-check-update'
export const UPDATE_DISMISSED_PREFIX = 'clipsync-update-dismissed-'
/** 启动后延迟约 8 秒再静默检查，避开首屏加载与登录/设备注册的请求高峰 */
export const AUTO_UPDATE_CHECK_DELAY_MS = 8000

/** 只依赖 localStorage 的最小接口，便于测试注入内存实现 */
export type UpdateStorage = Pick<Storage, 'getItem' | 'setItem'>

function resolveStorage(storage?: UpdateStorage | null): UpdateStorage | null {
  if (storage) return storage
  try {
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    /* 隐私模式等场景访问 localStorage 可能抛错 */
  }
  return null
}

/** 启动时是否自动检查更新：未设置或读取失败一律按默认开启处理 */
export function isAutoCheckUpdateEnabled(storage?: UpdateStorage | null): boolean {
  const s = resolveStorage(storage)
  if (!s) return true
  try {
    return s.getItem(AUTO_CHECK_UPDATE_KEY) !== 'false'
  } catch {
    return true
  }
}

export function setAutoCheckUpdateEnabled(enabled: boolean, storage?: UpdateStorage | null): void {
  const s = resolveStorage(storage)
  if (!s) return
  try {
    s.setItem(AUTO_CHECK_UPDATE_KEY, enabled ? 'true' : 'false')
  } catch {
    /* 存储不可用时静默降级为本次会话默认行为 */
  }
}

export function updateDismissedKey(version: string): string {
  return `${UPDATE_DISMISSED_PREFIX}${version}`
}

/** 某版本是否已被用户「稍后」跳过 */
export function isUpdateDismissed(version: string, storage?: UpdateStorage | null): boolean {
  if (!version) return false
  const s = resolveStorage(storage)
  if (!s) return false
  try {
    // 键存在即视为该版本已跳过（不限定具体值，便于兼容手工写入/旧数据）
    return s.getItem(updateDismissedKey(version)) !== null
  } catch {
    return false
  }
}

/** 记录跳过某个版本（仅非强更版本会调用） */
export function dismissUpdateVersion(version: string, storage?: UpdateStorage | null): void {
  if (!version) return
  const s = resolveStorage(storage)
  if (!s) return
  try {
    s.setItem(updateDismissedKey(version), '1')
  } catch {
    /* ignore */
  }
}

/**
 * 是否应该向用户展示某版本的更新提示：
 *   · 无版本号 → 不提示；
 *   · forceUpdate=true → 始终提示（不可跳过）；
 *   · 普通更新 → 未被该版本跳过时才提示。
 */
export function shouldShowUpdatePrompt(version: string, forceUpdate: boolean, storage?: UpdateStorage | null): boolean {
  if (!version) return false
  if (forceUpdate) return true
  return !isUpdateDismissed(version, storage)
}
