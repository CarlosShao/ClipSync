import { ref, getCurrentScope, onScopeDispose, type Ref } from 'vue'

/**
 * 隐私面纱（SPEC §7.4 / §9.3）：
 * - 模块级单例 ref，开启时给 <html> 加 `privacy-veil`（CSS blur 规则在 globals.css）
 * - 全局快捷键 Ctrl+Alt+H（只绑定一次；最后一个订阅者卸载时解绑并自动关闭面纱）
 * - 永不写入 localStorage/sessionStorage：刷新或登出后默认关闭，符合安全预期
 */
const veilOn = ref(false)
let subscribers = 0
let listenerAttached = false

function isShortcut(e: KeyboardEvent): boolean {
  return e.ctrlKey && e.altKey && !e.metaKey && e.key.toLowerCase() === 'h'
}

function onKeydown(e: KeyboardEvent) {
  if (!isShortcut(e)) return
  e.preventDefault()
  setVeil(!veilOn.value)
}

function attachListener() {
  if (listenerAttached || typeof window === 'undefined') return
  window.addEventListener('keydown', onKeydown)
  listenerAttached = true
}

function detachListener() {
  if (!listenerAttached || typeof window === 'undefined') return
  window.removeEventListener('keydown', onKeydown)
  listenerAttached = false
}

function applyClass(on: boolean) {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('privacy-veil', on)
  }
}

export function setVeil(on: boolean) {
  veilOn.value = on
  applyClass(on)
}

export function toggleVeil() {
  setVeil(!veilOn.value)
}

/** 测试与登出兜底：强制关闭并解绑全局监听 */
export function resetPrivacyVeil() {
  subscribers = 0
  detachListener()
  setVeil(false)
}

export function usePrivacyVeil(): { veilOn: Ref<boolean>; toggleVeil: () => void; setVeil: (on: boolean) => void } {
  attachListener()
  subscribers++
  if (getCurrentScope()) {
    onScopeDispose(() => {
      subscribers = Math.max(0, subscribers - 1)
      if (subscribers === 0) {
        // 最后一个宿主（如 TitleBar）卸载（登出/切页）时立即关闭面纱并解绑
        setVeil(false)
        detachListener()
      }
    })
  }
  return { veilOn, toggleVeil, setVeil }
}
