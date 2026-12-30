<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, defineAsyncComponent, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useConfigStore } from '@/stores/configStore'
import { useTheme, resolvedMode } from '@/composables/useTheme'
import { useI18n } from '@/composables/useI18n'
import { useClipboard } from '@/composables/useClipboard'
import { useDevice } from '@/composables/useDevice'
import { useWebSocket } from '@/composables/useWebSocket'
import { useNotifications } from '@/composables/useNotifications'
import { useAnnouncements, type Announcement } from '@/composables/useAnnouncements'
import { useSonner } from '@/composables/useSonner'
import { usePrivacy } from '@/composables/usePrivacy'
import {
  setKeyboardLayer,
  topKeyboardLayer,
  resetKeyboardLayers,
  setQuickPasteOpen,
} from '@/composables/useClipboardKeyboard'
import * as tauri from '@/lib/tauri'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import AppSidebar from '@/components/layout/AppSidebar.vue'
import TitleBar from '@/components/layout/TitleBar.vue'
import ClipboardView from '@/components/clipboard/ClipboardView.vue'
// FavoritesView 非首屏（仅切到收藏页时挂载），改异步避免启动即解析其代码
const FavoritesView = defineAsyncComponent(() => import('@/components/clipboard/FavoritesView.vue'))
// TemplatesView 非首屏，异步加载
const TemplatesView = defineAsyncComponent(() => import('@/components/clipboard/TemplatesView.vue'))
import QuickPastePanel from '@/components/QuickPastePanel.vue'
import ModalDialog from '@/components/ui/ModalDialog.vue'
import MotionOverlay from '@/components/ui/MotionOverlay.vue'
import SyncStatusDock from '@/components/sync/SyncStatusDock.vue'
import { uploadToServer } from '@/composables/clipboardUpload'
import { incomingDirectItem } from '@/composables/useDirectSend'
import { useSyncLog } from '@/composables/useSyncLog'
import { markRecentArrival } from '@/composables/clipboardState'
import CommandPalette from '@/components/layout/CommandPalette.vue'
// 设置类页面非首屏，改为异步加载，避免初始化时全部解析进内存
// v2 原型：设置是页面（settings.html），不是弹窗 —— 复用 settings-dialog/ 下的分组组件
const SettingsView = defineAsyncComponent(() => import('@/components/settings/SettingsView.vue'))
// AI 聊天面板非首屏，异步加载
const AiChatPanel = defineAsyncComponent(() => import('@/components/ai/AiChatPanel.vue'))
const AiSummaryFloat = defineAsyncComponent(() => import('@/components/AiSummaryFloat.vue'))
const ProfileView = defineAsyncComponent(() => import('@/components/settings/ProfileView.vue'))
const DevicesView = defineAsyncComponent(() => import('@/components/settings/DevicesView.vue'))
const NotificationsView = defineAsyncComponent(() => import('@/components/settings/NotificationsView.vue'))
// ModalManager 携带全套重型库（pdfjs/xlsx/mammoth/highlight.js/jszip/qrcode/jsqr/marked），
// 改为异步 + v-if 门控，仅在真正需要时才加载进内存，避免启动即常驻数十 MB
const ModalManager = defineAsyncComponent(() => import('@/components/modals/ModalManager.vue'))
import OnboardingView from '@/components/OnboardingView.vue'
import CoachMarks from '@/components/CoachMarks.vue'
import SatisfactionSurvey from '@/components/SatisfactionSurvey.vue'
import { perfFirstDataLoad } from '@/utils/perfMonitor'
import { useFeatureFlags } from '@/composables/useFeatureFlags'
import { useMenuAccess } from '@/composables/useMenuAccess'
import { invalidatePlanLimits } from '@/composables/usePlanLimits'
import { invalidateCurrentSubscription } from '@/composables/useSubscriptionAccess'
// AN-02：客户端策略下发（启动拉取 + WS policies.updated + 同步间隔/历史上限钳制）
import {
  refreshPolicies,
  applyPolicySnapshot,
  minSyncIntervalMinutes,
  maxHistoryCeiling,
} from '@/composables/usePolicy'
import { api, toggleSensitive } from '@/api/client'
import { ensureDeviceId } from '@/composables/clipboardUpload'
import { Lock, AlertTriangle, Megaphone, X } from 'lucide-vue-next'
import {
  AUTO_UPDATE_CHECK_DELAY_MS,
  dismissUpdateVersion,
  isAutoCheckUpdateEnabled,
  shouldShowUpdatePrompt,
} from '@/utils/updateCheck'

const configStore = useConfigStore()
const { t, tf, currentLang } = useI18n()
const clip = useClipboard()
const device = useDevice()
const ws = useWebSocket()
const notif = useNotifications()
// CO-35 公告投递：启动/登录后拉取（HomeView 是登录后唯一壳视图，两种路径都经过这里）
const ann = useAnnouncements()
const { toggleMode } = useTheme()
const toast = useSonner()
const privacy = usePrivacy()
const route = useRoute()
const router = useRouter()
// 功能开关 WS 推送写入快照（feature_flags.updated 分支用）
const { applyFeatureFlags } = useFeatureFlags()
// 菜单访问控制（MA-02）：AI/订阅入口显隐统一走注册表判定
const { can } = useMenuAccess()
const aiEnabled = computed(() => can('nav.ai'))

const sidebarOpen = ref(true)
const currentSub = ref('clipboard') // will be synced with route
const showQuickPaste = ref(false)
// 新建文本剪贴独立轻量弹窗（快速粘贴历史统一走 Spotlight 独立窗后，「新建剪贴」职能由此承接）
const showNewClipDialog = ref(false)
const newClipText = ref('')
const newClipSaving = ref(false)

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function toggleQuickPaste() {
  if (isTauriRuntime()) {
    tauri.toggleQuickPasteWindow().catch((e) => console.warn('[Home] toggleQuickPasteWindow failed:', e))
    return
  }
  showQuickPaste.value = !showQuickPaste.value
}

function openNewClipDialog() {
  newClipText.value = ''
  showNewClipDialog.value = true
  showQuickPaste.value = false
}

async function submitNewClip() {
  const text = newClipText.value.trim()
  if (!text || newClipSaving.value) return
  newClipSaving.value = true
  try {
    const ok = await uploadToServer(text, 'text')
    if (ok) {
      showNewClipDialog.value = false
      toast.show(tf('new_clip_created', '剪贴已创建并同步'), 'success')
    } else {
      toast.show(tf('text_upload_failed', '上传失败，草稿已保留，可重试'), 'error')
    }
  } finally {
    newClipSaving.value = false
  }
}

function onOpenNewClipEvent() {
  openNewClipDialog()
}
window.addEventListener('clipsync:new-clip', onOpenNewClipEvent)
;(window as any).__openNewClip = openNewClipDialog
// 版本历史弹窗作用的条目 id（B9：由列表「更多 → 版本历史」写入，传给 ModalManager）
const versionItemId = ref('')

// Avatar URL：头像可在 Profile 页随时更换，必须保持响应式并监听变更事件
// （旧实现只在挂载时读一次 localStorage，改头像后侧栏不更新）
const userAvatarUrl = ref(
  typeof localStorage !== 'undefined' ? localStorage.getItem('clipsync-avatar') || undefined : undefined,
)
function syncAvatarFromStorage() {
  userAvatarUrl.value = localStorage.getItem('clipsync-avatar') || undefined
}
window.addEventListener('clipsync:avatar-changed', syncAvatarFromStorage)
// 跨窗口（其它 webview 改了头像）经 storage 事件同步
window.addEventListener('storage', (e) => {
  if (e.key === 'clipsync-avatar') syncAvatarFromStorage()
})
// 侧栏「公告」入口（AppSidebar）→ 打开公告列表弹窗（模块级单例状态，跨组件总线模式）
function openAnnouncementsFromSidebar() {
  showAnnouncementList.value = true
  ann.announcements.value.forEach((a) => {
    if (!ann.isRead(a.id)) ann.markRead(a.id)
  })
}
window.addEventListener('clipsync:open-announcements', openAnnouncementsFromSidebar)

// ===== 订阅态收敛（窗口重新获得焦点时）=====
// 档位可以在应用外侧被改动：管理台通过/驳回退款、客服赠送、到期降级。客户端原先只在
// 启动/登录和「自己按下按钮」那一刻拉 auth/me，于是出现「个人资料卡片已还原 Pro、
// 侧栏还在催升级」——两处读的是不同快照（卡片查 /subscriptions/current，侧栏读 auth/me）。
// 焦点回来时统一作废重拉，侧栏/限额/卡片一起收敛到同一个真相。
let planSyncedAt = 0
async function syncPlanSnapshot() {
  if (!configStore.isLoggedIn) return
  const now = Date.now()
  // 焦点事件很频繁（切窗口、弹窗），60s 内只收敛一次，别把它变成轮询
  if (now - planSyncedAt < 60_000) return
  planSyncedAt = now
  invalidatePlanLimits()
  invalidateCurrentSubscription()
  await configStore.fetchUserProfile()
  window.dispatchEvent(new CustomEvent('clipsync:subscription-changed'))
}
function onWindowFocus() {
  void syncPlanSnapshot()
}
// 打包后 webview 的 DOM focus 不保证触发，优先用 Tauri 窗口事件；浏览器 dev 无 IPC 走 DOM。
const tauriFocusUnlisten: Array<() => void> = []
if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
  getCurrentWindow()
    .onFocusChanged(({ payload: focused }) => {
      if (focused) void syncPlanSnapshot()
    })
    .then((fn) => tauriFocusUnlisten.push(fn))
    .catch((e) => console.warn('[HomeView] onFocusChanged 注册失败，退回 DOM focus：', e))
}
window.addEventListener('focus', onWindowFocus)

onUnmounted(() => {
  window.removeEventListener('clipsync:avatar-changed', syncAvatarFromStorage)
  window.removeEventListener('clipsync:open-announcements', openAnnouncementsFromSidebar)
  window.removeEventListener('clipsync:new-clip', onOpenNewClipEvent)
  delete (window as any).__openNewClip
  window.removeEventListener('focus', onWindowFocus)
  tauriFocusUnlisten.splice(0).forEach((fn) => fn())
})

// SPEC §9.2 设置跳转契约：只写 sessionStorage + switchSub('settings')，不重复 dispatch 防循环
function onOpenSettingsSection(e: Event) {
  const detail = (e as CustomEvent).detail
  if (detail && typeof detail === 'object') {
    try {
      sessionStorage.setItem('clipsync-pending-settings-section', JSON.stringify(detail))
    } catch {
      /* ignore */
    }
  }
  switchSub('settings')
}
window.addEventListener('clipsync:open-settings-section', onOpenSettingsSection)
onUnmounted(() => window.removeEventListener('clipsync:open-settings-section', onOpenSettingsSection))

// Sync route param to currentSub (both initial load and runtime navigation)
if (route.params.sub) currentSub.value = route.params.sub as string
watch(
  () => route.params.sub,
  (sub) => {
    if (sub) currentSub.value = sub as string
  },
)

// === 死设置接线（B8）+ 客户端策略钳制（AN-02）===
// syncInterval 的单位是「分钟」（GeneralSettings 选项：0 实时 / 5 / 15），
// 0 = 纯事件驱动，不再兜底轮询。
// AN-02：服务端策略 sync_interval_min_minutes 为下限（未配置 = 0 = 不干预，原行为）。
const effectiveSyncInterval = computed(() =>
  Math.max(Number(configStore.syncInterval) || 0, minSyncIntervalMinutes.value),
)
watch(effectiveSyncInterval, (v) => clip.setPollInterval(Number(v) * 60_000), { immediate: true })
// maxHistory：本地列表保留上限。999999 表示「无限」（Pro 专属），归一为 0 = 不裁剪。
// AN-02：服务端策略 max_history_items 为上限（未配置 = 0 = 不干预，原行为）；
// 策略生效时「无限」也被钳制到上限（企业管控语义优先于套餐「无限」）。
const effectiveMaxHistory = computed(() => {
  const ceiling = maxHistoryCeiling.value
  const v = Number(configStore.maxHistory) || 0
  const capped = ceiling > 0 ? Math.min(v, ceiling) : v
  return capped >= 999999 ? 0 : capped
})
watch(effectiveMaxHistory, (v) => clip.setMaxHistory(Number(v)), { immediate: true })

// Modal state
const showModalType = ref('')
const showForgotPwd = ref(false)
const previewItem = ref<any>(null)
const previewType = ref('')
const confirmMessage = ref('')
let confirmCallback: (() => void) | null = null
// 门控：仅当有弹窗/忘记密码/预览项时才挂载 ModalManager（否则其重型库常驻内存）
const modalManagerActive = computed(() => !!showModalType.value || showForgotPwd.value || !!previewItem.value)
// 首次激活后永久 true：关闭弹窗时不再 v-if 卸载整个 ModalManager，让内部 ModalDialog 播完退场动画
const modalManagerEverOpened = ref(false)
watch(
  modalManagerActive,
  (active) => {
    if (active) modalManagerEverOpened.value = true
  },
  { immediate: true },
)
const showOnboarding = ref(!localStorage.getItem('clipsync-onboarded'))
const showCoachMarks = ref(false)
const aiSidebarOpen = ref(false)
// 原型 cmdk：Ctrl K / 顶栏搜索 打开命令导航弹窗（前往各页 / AI / 快速粘贴 / 主题），快速粘贴面板仍由 Ctrl+Shift+V 打开
const commandPaletteOpen = ref(false)
// 设备页「同步日志」数据源：WS 下行事件入 log（上行在 useClipboard 采集处入）
const syncLog = useSyncLog()
// AI 功能开关集中守卫：开关关闭时快捷键/侧栏/托盘任何路径都无法打开 AI 面板，
// 且开关切换为关闭时立即收起已打开的面板（全链路隐藏，服务端 403 兜底依旧有效）。
function toggleAiPanel() {
  if (!aiEnabled.value) return
  aiSidebarOpen.value = !aiSidebarOpen.value
}
watch(aiEnabled, (on) => {
  if (!on) aiSidebarOpen.value = false
})
function openAiSettings() {
  // 开关关闭时不允许进入 AI 供应商配置页（防止「未配置供应商→添加供应商」死路）
  if (!aiEnabled.value) return
  switchSub('settings')
}
// 设置弹窗关闭：抽成方法而非多语句内联 handler —— prettier 会把
// `@close="a; b"` 拆行并丢掉分号，导致 Vue 模板表达式解析失败（构建报错）。
function openModalFromDialog(type: string) {
  showModalType.value = type
}

// PIN verification dialog
const showPinDialog = ref(false)
const pinInput = ref('')
const pinVerifying = ref(false)
const pinError = ref('')
const pinNoPinSet = ref(false)
const pinCountdown = ref(0) // remaining seconds shown in dialog
let pinCountdownTimer: ReturnType<typeof setInterval> | null = null
const pinBtnDisabled = computed(() => pinVerifying.value || !pinInput.value)

function startPinCountdown() {
  stopPinCountdown()
  pinCountdown.value = Math.ceil(privacy.pinRemaining.value / 1000)
  pinCountdownTimer = setInterval(() => {
    const remaining = privacy.pinRemaining.value
    pinCountdown.value = remaining > 0 ? Math.ceil(remaining / 1000) : 0
    if (remaining <= 0) stopPinCountdown()
  }, 1000)
}
function stopPinCountdown() {
  if (pinCountdownTimer) {
    clearInterval(pinCountdownTimer)
    pinCountdownTimer = null
  }
  pinCountdown.value = 0
}

function openPinDialog() {
  showPinDialog.value = true
  pinInput.value = ''
  pinError.value = ''
  pinNoPinSet.value = false
  startPinCountdown()
}
function openPinSetupPrompt() {
  showPinDialog.value = true
  pinInput.value = ''
  pinError.value = ''
  pinNoPinSet.value = true
  stopPinCountdown()
}
function closePinDialog() {
  showPinDialog.value = false
  pinInput.value = ''
  pinError.value = ''
  pinNoPinSet.value = false
  stopPinCountdown()
}
function goToSettings() {
  closePinDialog()
  switchSub('settings')
}
async function verifyPin() {
  pinError.value = ''
  if (!pinInput.value) {
    pinError.value = t('pin_required') || '请输入 PIN'
    return
  }
  pinVerifying.value = true
  try {
    await new Promise((r) => setTimeout(r, 200))
    const ok = await privacy.verifyPin(pinInput.value)
    if (ok) {
      closePinDialog()
      toast.show(t('pin_verified') || 'PIN 验证成功', 'success')
    } else {
      pinError.value = t('pin_wrong') || 'PIN 错误'
    }
  } finally {
    pinVerifying.value = false
  }
}

let stopPolling: (() => void) | null = null
let toggleAiHandler: (() => void) | null = null
// ws.onMessage 返回的取消函数。useWebSocket 的 handlers 是模块级数组，组件卸载/登出时
// 不会自动摘除 —— 不保存并调用它，重新登录会再挂一个 handler，一次推送触发 N 次刷新。
let offWsMessage: (() => void) | null = null
let nativeNotifPermission = false
// 托盘菜单事件（A7 由 Rust emit，前端只 listen）：卸载时统一摘除
let trayUnlisteners: (() => void)[] = []
// === 启动自动检查更新（规格 §3.4）===
// 静默检查结果：非阻塞提示条；forceUpdate 时无「稍后」、不可跳过
const startupUpdate = ref<{ version: string; forceUpdate: boolean } | null>(null)
const installingStartupUpdate = ref(false)
let startupUpdateTimer: ReturnType<typeof setTimeout> | null = null
let startupUpdateDisposed = false

// === CO-21 维护模式（桌面横幅 + 同步暂停）===
// 数据源：启动时 GET /api/app/maintenance（公开快照端点，无需 token）+ WS maintenance.updated 推送。
// 开启时暂停 clip 自动轮询与原生剪贴板监听（等价「自动同步暂停」），不改动用户 autoSync 偏好，
// 恢复时反向；同步请求的强制拦截仍由服务端 maintenanceGuard（503）权威兜底。
const maintenanceOn = ref(false)
function setMaintenanceMode(mode: unknown) {
  maintenanceOn.value = mode === 'on'
}
watch([maintenanceOn, () => configStore.autoSync], ([on, autoSync]) => {
  if (on) {
    // 维护开启：停轮询 + 停原生剪贴板监听（Rust 侧 start/stop 均幂等）
    stopPolling?.()
    stopPolling = null
    tauri.stopClipboardMonitor().catch(() => {})
  } else {
    // 维护关闭（或维护期间用户拨动 autoSync 开关）：按当前偏好恢复
    if (!stopPolling) stopPolling = clip.startPolling(1500)
    if (autoSync) tauri.startClipboardMonitor().catch(() => {})
  }
})

// === CO-35 公告横幅 + 全部公告弹窗 ===
// 横幅展示最新一条「未读且未关闭」的公告（2026-09-09 修复：此前只认 persistent，
// 而管理台默认下发的是 once——once 公告完全静默、无任何触达，用户验收打回）。
// once 语义 = 「显示 1 次」：点「我知道了」即 markRead 永不再弹；persistent 关闭后仅当次隐藏。
// 关闭记忆走 localStorage 键 dismissed-announcement-{id}（useAnnouncements 内读写），
// 会话内用 ref 同步驱动响应式（isDismissed 读 localStorage 不具备响应性）。
const bannerDismissedId = ref('')
const bannerAnnouncement = computed<Announcement | null>(
  () =>
    ann.announcements.value.find(
      (a) => !ann.isRead(a.id) && bannerDismissedId.value !== a.id && !ann.isDismissed(a.id),
    ) || null,
)
const showAnnouncementList = ref(false)
// 「我知道了」：写关闭记忆 + 上报已读回执
function dismissAnnouncementBanner() {
  if (!bannerAnnouncement.value) return
  ann.dismissAnnouncement(bannerAnnouncement.value.id)
  bannerDismissedId.value = bannerAnnouncement.value.id
}
// 「查看全部」：弹窗展示即视为阅读，未读逐条上报回执（fire-and-forget，
// markRead 内部已读短路防重复）
function openAnnouncementList() {
  showAnnouncementList.value = true
  ann.announcements.value.forEach((a) => {
    if (!ann.isRead(a.id)) ann.markRead(a.id)
  })
}
function formatAnnouncementTime(iso: string) {
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? new Date(t).toLocaleString() : ''
}

function detachTrayListeners() {
  trayUnlisteners.forEach((fn) => {
    try {
      fn()
    } catch {
      /* ignore */
    }
  })
  trayUnlisteners = []
}

function detachWsHandler() {
  offWsMessage?.()
  offWsMessage = null
}

// === 键盘层级栈登记 ===
// Esc 由最高层消费（PIN > 预览 > ModalManager 弹窗 > AI 面板 > 快速粘贴 > 列表），
// 列表快捷键在任意弹层打开时被冻结（见 useClipboardKeyboard）。
watch(
  [
    showPinDialog,
    previewItem,
    showModalType,
    showForgotPwd,
    aiSidebarOpen,
    showQuickPaste,
    showNewClipDialog,
    showAnnouncementList,
  ],
  () => {
    setKeyboardLayer('pin', showPinDialog.value)
    setKeyboardLayer('preview', !!previewItem.value)
    setKeyboardLayer(
      'modal',
      !!(showModalType.value || showForgotPwd.value || showNewClipDialog.value || showAnnouncementList.value),
    )
    setKeyboardLayer('ai', aiSidebarOpen.value)
    // 快速粘贴面板是全局单例：HomeView 的 showQuickPaste 是唯一真相源
    setQuickPasteOpen(showQuickPaste.value)
  },
  { immediate: true },
)

/**
 * 真实更新检查（B10：托盘「检查更新」菜单入口）。
 * 走 A7 的 check_for_updates 命令：未配置 pubkey 时 Rust 会 reject，
 * 此时必须给出明确失败提示，绝不能谎报"已是最新"。
 */
async function runUpdateCheck() {
  try {
    const res = await tauri.checkForUpdates()
    if (res?.hasUpdate) toast.show(t('upd_available', { v: res.version || '' }), 'success')
    else toast.show(t('upd_uptodate'), 'info')
  } catch (e: any) {
    console.warn('[Home] check for updates failed:', e?.message || e)
    toast.show(t('upd_check_failed'), 'error')
  }
}

/** 查询服务端强更标记（与 AboutView 同源）；失败静默按普通更新处理 */
async function fetchForceUpdateFlag(): Promise<boolean> {
  try {
    const r = await api<{ forceUpdate?: boolean }>('GET', '/api/app/version')
    return !!(r.ok && r.data && r.data.forceUpdate)
  } catch {
    return false
  }
}

/**
 * 启动后静默检查更新：已是最新/失败不提示（不弹 toast 打扰），
 * 只有发现更新且未被该版本跳过（或强更）时才展示顶部更新提示条。
 */
async function runSilentStartupUpdateCheck() {
  try {
    const res = await tauri.checkForUpdates()
    if (startupUpdateDisposed) return
    if (!res?.hasUpdate || !res.version) return
    const forceUpdate = await fetchForceUpdateFlag()
    if (startupUpdateDisposed) return
    if (!shouldShowUpdatePrompt(res.version, forceUpdate)) return
    startupUpdate.value = { version: res.version, forceUpdate }
  } catch (e: unknown) {
    // 静默失败：不打扰用户（手动检查/托盘检查仍会给出明确错误提示）
    console.warn('[Home] silent update check failed:', e instanceof Error ? e.message : e)
  }
}

async function installStartupUpdate() {
  if (installingStartupUpdate.value) return
  installingStartupUpdate.value = true
  toast.show(t('sg_update_installing'), 'info')
  try {
    await tauri.installUpdate()
  } catch (e: unknown) {
    const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
    const msg = raw === 'UPDATER_NOT_CONFIGURED' ? t('sg_update_not_configured') : raw || t('sg_update_fail')
    toast.show(msg, 'error')
  } finally {
    installingStartupUpdate.value = false
  }
}

function dismissStartupUpdate() {
  if (!startupUpdate.value || startupUpdate.value.forceUpdate) return
  dismissUpdateVersion(startupUpdate.value.version)
  startupUpdate.value = null
}

/** 列表「更多 → 版本历史」：记录条目 id 并打开版本历史弹窗（B9 / 决策 D4） */
function onVersionHistory(item: any) {
  versionItemId.value = item?.id || ''
  showModalType.value = 'versions'
}

/** Send a native OS notification (system tray balloon). Silently skips if permission denied. */
function notifyNative(title: string, body: string) {
  if (!nativeNotifPermission) return
  try {
    sendNotification({ title, body })
  } catch {
    /* plugin not available */
  }
}

// 同步通知节流：连复制时不要每条都弹（与下方的收敛逻辑配套）
let lastSyncNotifAt = 0

onMounted(async () => {
  // Request native notification permission once
  try {
    if (await isPermissionGranted()) {
      nativeNotifPermission = true
    } else {
      nativeNotifPermission = (await requestPermission()) === 'granted'
    }
  } catch {
    /* plugin not available in dev mode */
  }

  stopPolling = clip.startPolling(1500)
  // 首屏启动时预热 deviceId：离线队列的 create payload 必须带有效 deviceId，
  // 等断网后再现取会失败，导致无法入队。
  ensureDeviceId().catch(() => null)
  device.loadDevices()
  ws.connect()
  notif.loadHistory()
  // CO-35：公告快照（optionalAuth，未登录也能拉 audience='all'，失败静默）
  ann.fetchAnnouncements()
  // AN-02：客户端策略快照（公开端点 + ETag 短缓存，失败静默按默认语义）
  void refreshPolicies()
  // CO-21：维护模式初始快照（公开端点，无需 token）；后续变化走 WS maintenance.updated
  api('GET', '/api/app/maintenance')
    .then((res) => {
      if (res.ok && res.data) setMaintenanceMode((res.data as any).maintenance)
    })
    .catch(() => {})
  // WebSocket 推送（设备注册后后端定向广播）→ 刷新列表 + 弹系统通知；通知推送 → 实时插入收件箱
  // 事件名与后端广播契约对齐：clipboard.js 广播 new_clipboard / clipboard_updated / clipboard_favorite / clipboard_deleted
  offWsMessage = ws.onMessage((data) => {
    if (data?.type === 'new_clipboard' || data?.type === 'clipboard_updated' || data?.type === 'clipboard_favorite') {
      syncLog.pushFromWs(data)
    }
    if (data?.type === 'clipboard_direct' && data.item) {
      incomingDirectItem.value = data.item
      notifyNative(t('app_name'), tf('direct_send_received', '另一台设备向你发送了一条剪贴内容'))
      return
    }
    if (data?.type === 'new_clipboard') {
      // 新条目滑入标记：服务端广播有两种形态——单条 item（clipboard.js / media.js /
      // chunked-upload.js）与批量 items 数组（sync.js，手机端复制走的批量同步）。
      // refresh 重取列表渲染时命中即播一次性行进动画（乐观本地 id 被服务端 id 替换后不命中、不重播）
      const arrivedIds = data.item?.id
        ? [data.item.id]
        : Array.isArray(data.items)
          ? data.items.map((i: { id?: string }) => i?.id)
          : []
      for (const id of arrivedIds) {
        if (id) markRecentArrival(String(id))
      }
      const applyRealtime = (clip as any).applyRealtimeMessage
      const handled = typeof applyRealtime === 'function' ? !!applyRealtime(data) : false
      if (!handled) clip.loadClipboardItems({ silent: true } as any)
      perfFirstDataLoad()
      // 通知收敛（用户反馈：每次复制都弹太吵）：
      // ① 只通知「远端设备同步来的内容」——服务端会把本机上传广播回来，不过滤就是自回声刷屏；
      // ② 窗口聚焦时不打扰（正在看应用，通知无信息量）；
      // ③ 10 秒节流，连发场景只弹第一条。
      const srcDevice = data.item?.sourceDeviceId || ''
      const localDeviceId = localStorage.getItem('clipsync-device-id')
      const isRemote = !!srcDevice && srcDevice !== localDeviceId
      const now = Date.now()
      if (isRemote && !document.hasFocus() && now - lastSyncNotifAt > 10_000) {
        lastSyncNotifAt = now
        const dName = device.devices.value.find((d) => d.id === srcDevice)?.name
        const rawPreview = String(data.item?.contentPreview || '')
        // B7：E2E 条目预览是 [E2E] 占位——通知里换成本地化文案，不显示裸占位符
        const preview = rawPreview === '[E2E]' ? t('e2e_notif_placeholder', '端到端加密内容') : rawPreview
        const label = dName || t('remote_device', '远端设备')
        const text = preview ? preview.slice(0, 80) : t('empty_action')
        try {
          notifyNative(label, text)
        } catch {
          /* ignore */
        }
      }
      // 远程条目自动写入系统剪贴板（2026-09：手机复制/截图 → PC 无需打开本应用直接 Ctrl+V）。
      // 服务端 broadcastToUser 包含来源设备自身，必须按 deviceId 过滤自己的上传回声；
      // 延迟到列表刷新之后执行（autoCopyRemoteItem 内部找不到条目还会刷新+重试），
      // 真实条目才带 metadata，密码保护判定才有依据。
      const incoming = data.item
      const myDeviceId = localStorage.getItem('clipsync-device-id')
      if (incoming?.id && incoming?.sourceDeviceId && incoming.sourceDeviceId !== myDeviceId) {
        setTimeout(() => {
          clip.autoCopyRemoteItem(incoming.id).catch(() => {})
        }, 500)
      }
    } else if (
      data?.type === 'clipboard_updated' ||
      data?.type === 'clipboard_favorite' ||
      data?.type === 'clipboard_deleted'
    ) {
      const applyRealtime = (clip as any).applyRealtimeMessage
      const handled = typeof applyRealtime === 'function' ? !!applyRealtime(data) : false
      if (!handled) clip.loadClipboardItems({ silent: true } as any)
    }
    if (data?.type === 'registered') {
      // 设备注册成功（含断线重连）：先感知断线窗口内其他设备的删除（墓碑流水），
      // 再静默补齐新增（不闪首屏骨架）。失败静默，靠后续手动刷新兜底。
      clip
        .syncDeletions()
        .then(() => clip.loadClipboardItems({ silent: true } as any))
        .catch(() => {})
    }
    if (data?.type === 'feature_flags.updated') {
      // 管理台切换功能开关的全端广播：直接写快照，AI/分享等入口即时显隐
      applyFeatureFlags(data.flags)
    }
    if (data?.type === 'policies.updated') {
      // AN-02：管理台更新客户端策略的全端广播 → 直接写快照，钳制/置灰即时生效
      applyPolicySnapshot(data.policies)
    }
    if (data?.type === 'maintenance.updated') {
      // CO-21：管理台切换维护模式的全端广播（mode: 'on' | 'off'）→ 横幅 + 同步暂停即时切换
      setMaintenanceMode(data.mode)
    }
    if (data?.type === 'force_logout') {
      // AF-41：管理台「远程下线」——服务端已推送指令并断开本设备连接，
      // 清除本地登录态回登录页（重新登录即重新信任设备）
      void notifyNative(t('app_name'), data.reason || t('kicked_by_admin'))
      handleLogout()
      return
    }
    if (data?.type === 'announcement.new') {
      // AN-05：管理台下发公告的全端广播 → 立即拉取（横幅/未读数自动响应）
      ann.fetchAnnouncements().catch(() => {})
    }
    if (data?.type === 'notification') {
      notif.pushRealtime(data)
      // Also push native notification for server-initiated alerts
      const title = data.title || t('app_name')
      const body = data.body || ''
      if (body) notifyNative(title, body)
    }
  })

  // Expose the quick-paste toggle for the Rust global-shortcut handler to call via eval.
  // This is the SINGLE source of truth — the visible panel is bound to HomeView's showQuickPaste.
  ;(window as any).__toggleQuickPaste = () => {
    toggleQuickPaste()
  }
  ;(window as any).__toggleWindow = () => {
    tauri.toggleWindow()
  }
  ;(window as any).__toggleTheme = () => {
    toggleMode()
  }
  ;(window as any).__toggleAiPanel = () => {
    toggleAiPanel()
  }
  ;(window as any).__isAiPanelOpen = () => aiSidebarOpen.value

  // 恢复全局快捷键（快速粘贴 / 显隐主窗口 / AI 面板）。
  // Rust setup 启动时也会注册默认值，这里把用户自定义或默认值整体重设一次，
  // 避免 HMR 未重编 Rust 时用了旧二进制里的默认快捷键。
  try {
    const saved = JSON.parse(localStorage.getItem('clipsync-custom-shortcuts') || '{}')
    const defaultGlobals: Record<string, string[]> = {
      quickPaste: ['Ctrl', 'Shift', 'V'],
      toggleWindow: ['Ctrl', 'Alt', 'Space'],
      toggleAiPanel: ['Ctrl', 'Shift', 'A'],
    }
    const globalMap: Record<string, string> = {}
    for (const gid of Object.keys(defaultGlobals)) {
      const ks = saved[gid] || defaultGlobals[gid]
      if (Array.isArray(ks) && ks.length) globalMap[gid] = ks.join('+')
    }
    if (Object.keys(globalMap).length) {
      tauri.setGlobalShortcuts(globalMap).catch((e) => console.warn('[Home] setGlobalShortcuts failed:', e))
    }
  } catch (e) {
    console.warn('[Home] shortcut restore failed:', e)
  }

  // === 托盘菜单事件（B10）===
  // Rust 侧（A7）emit tray://open-settings / tray://check-updates。
  // 若 A 流尚未 emit，listen 只是静默挂起一个永不触发的监听器，不会报错。
  try {
    trayUnlisteners.push(
      await listen('tray://open-settings', () => {
        switchSub('settings')
      }),
    )
  } catch (e) {
    console.warn('[Home] listen tray://open-settings failed:', e)
  }
  try {
    trayUnlisteners.push(await listen('tray://check-updates', () => runUpdateCheck()))
  } catch (e) {
    console.warn('[Home] listen tray://check-updates failed:', e)
  }
  // v2 原型：业务页「原位 AI」按钮 → 呼出 AI dock（未打开时）
  const onToggleAi = () => {
    if (!aiSidebarOpen.value) toggleAiPanel()
  }
  toggleAiHandler = onToggleAi
  window.addEventListener('clipsync:toggle-ai', onToggleAi)

  document.addEventListener('keydown', handleGlobalKeydown)
  try {
    tauri.setTitlebarMode(resolvedMode.value === 'dark')
  } catch (e) {
    console.warn('[Home] setTitlebarMode failed:', e)
  }

  // 启动自动检查更新：延迟约 8 秒静默检查（关闭开关后不自动检查，手动/托盘入口仍可用）
  if (isAutoCheckUpdateEnabled()) {
    startupUpdateTimer = setTimeout(() => {
      startupUpdateTimer = null
      void runSilentStartupUpdateCheck()
    }, AUTO_UPDATE_CHECK_DELAY_MS)
  }
})

function onClipboardRefreshEvent() {
  void clip.loadClipboardItems({ silent: true } as any)
}
window.addEventListener('clipsync:clipboard-refresh', onClipboardRefreshEvent)

onUnmounted(() => {
  window.removeEventListener('clipsync:clipboard-refresh', onClipboardRefreshEvent)
  if (stopPolling) stopPolling()
  startupUpdateDisposed = true
  if (startupUpdateTimer) {
    clearTimeout(startupUpdateTimer)
    startupUpdateTimer = null
  }
  detachWsHandler()
  detachTrayListeners()
  resetKeyboardLayers()
  delete (window as any).__toggleQuickPaste
  delete (window as any).__toggleWindow
  delete (window as any).__toggleTheme
  if (toggleAiHandler) window.removeEventListener('clipsync:toggle-ai', toggleAiHandler)
  document.removeEventListener('keydown', handleGlobalKeydown)
})

function handleGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    // 按层级栈由高到低逐层消费：PIN 弹窗 > 预览弹窗 > ModalManager 弹窗 > AI 面板 > 快速粘贴。
    // 之前先从 quickPaste 开始判断，导致 PIN/预览弹窗开着时按 Esc 反而关掉了底层的面板。
    const layer = topKeyboardLayer()
    if (layer === 'pin') {
      closePinDialog()
      return
    }
    if (layer === 'preview') {
      closePreview()
      return
    }
    if (layer === 'modal') {
      if (showNewClipDialog.value) showNewClipDialog.value = false
      else if (showAnnouncementList.value) showAnnouncementList.value = false
      else showModalType.value = ''
      return
    }
    if (layer === 'ai') {
      aiSidebarOpen.value = false
      return
    }
    if (layer === 'quickPaste') {
      showQuickPaste.value = false
      return
    }
    return
  }
  // Ctrl+K 全局唯一入口（ClipboardView 侧已移除重复注册链，否则两条通道互相抵消）
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault()
    commandPaletteOpen.value = !commandPaletteOpen.value
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'j') {
    e.preventDefault()
    toggleAiPanel()
  }
  // Clearline 导航键位（与侧栏 kbd 提示一一对应）：Ctrl+1..4 切业务页，Ctrl+, 打开设置
  const NAV_KEYS: Record<string, string> = {
    '1': 'clipboard',
    '2': 'favorites',
    '3': 'templates',
    '4': 'devices',
  }
  if ((e.ctrlKey || e.metaKey) && NAV_KEYS[e.key]) {
    e.preventDefault()
    switchSub(NAV_KEYS[e.key])
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key === ',') {
    e.preventDefault()
    switchSub('settings')
  }
}

function switchSub(sub: string) {
  currentSub.value = sub
  router.push(`/app/${sub}`)
  if (sub === 'devices') device.loadDevices()
}

function openModal(type: string) {
  showModalType.value = type
}

// KeepAlive 动态子页：props/listeners 与原 v-if 链完全一致
const activeViewComponent = computed<Component>(() => {
  if (currentSub.value === 'clipboard' || currentSub.value === 'archive') return ClipboardView
  if (currentSub.value === 'favorites') return FavoritesView as unknown as Component
  if (currentSub.value === 'templates') return TemplatesView as unknown as Component
  if (currentSub.value === 'settings') return SettingsView as unknown as Component
  if (currentSub.value === 'profile') return ProfileView as unknown as Component
  if (currentSub.value === 'devices') return DevicesView as unknown as Component
  if (currentSub.value === 'notifications') return NotificationsView as unknown as Component
  return ClipboardView
})
const activeViewKey = computed(() =>
  currentSub.value === 'clipboard' || currentSub.value === 'archive' ? 'clipboard' : currentSub.value,
)
const activeViewProps = computed<Record<string, unknown>>(() => {
  const sub = currentSub.value
  if (sub === 'clipboard' || sub === 'archive') {
    return { mode: sub === 'archive' ? 'archive' : 'default', aiEnabled: aiEnabled.value }
  }
  if (sub === 'favorites' || sub === 'devices') return { aiEnabled: aiEnabled.value }
  if (sub === 'templates') return { aiEnabled: aiEnabled.value }
  if (sub === 'settings') return { aiEnabled: aiEnabled.value }
  return {}
})
const activeViewListeners = computed<Record<string, (...args: any[]) => void>>(() => {
  const sub = currentSub.value
  const common: Record<string, (...args: any[]) => void> = {
    'preview-image': onPreviewImage,
    'preview-text': onPreviewText,
    'preview-file': onPreviewFile,
    'show-pin-dialog': onShowPinDialog,
    'show-pin-setup': onShowPinSetup,
    'toggle-sensitive': onToggleSensitive,
  }
  if (sub === 'clipboard' || sub === 'archive') {
    return {
      ...common,
      'toggle-quick-paste': toggleQuickPaste,
      'toggle-theme': toggleMode,
      'version-history': onVersionHistory,
    }
  }
  if (sub === 'favorites') return common
  if (sub === 'settings' || sub === 'profile' || sub === 'devices') {
    return { 'open-modal': openModal }
  }
  return {}
})
function closeModal() {
  showModalType.value = ''
}

function onPreviewImage(item: any) {
  previewItem.value = item
  previewType.value = 'image'
}
function onPreviewText(item: any) {
  previewItem.value = item
  previewType.value = 'text'
}
function onPreviewFile(item: any) {
  // 统一走 DocPreviewModal（ModalManager）预览文件类型内容
  previewItem.value = item
  previewType.value = 'file'
}
function closePreview() {
  previewItem.value = null
  previewType.value = ''
}
function onShowPinDialog() {
  openPinDialog()
}
function onShowPinSetup() {
  openPinSetupPrompt()
}
async function onToggleSensitive(item: any) {
  try {
    const newVal = !item.metadata?.sensitive
    await toggleSensitive(item.id, newVal)
    // Update local item metadata
    const target = clip.items.value.find((i) => i.id === item.id)
    if (target) {
      ;(target as any).metadata = { ...(target as any).metadata, sensitive: newVal }
    }
    toast.show(newVal ? t('sens_locked') || '已标记为敏感' : t('sens_unlocked') || '已取消敏感标记', 'success')
  } catch (e: any) {
    toast.show(e.message || t('sens_toggle_fail') || '操作失败', 'error')
  }
}
function onOnboardingComplete() {
  showOnboarding.value = false
  // Show coach marks after onboarding completes
  if (!localStorage.getItem('clipsync-coach-done')) {
    showCoachMarks.value = true
  }
}

function onCoachMarksComplete() {
  showCoachMarks.value = false
}

function showConfirm(msg: string, cb: () => void) {
  confirmMessage.value = msg
  confirmCallback = cb
  showModalType.value = 'confirm'
}
function handleLogout() {
  // notif/ann/套餐/订阅等用户态清理已收敛进 configStore.logout() → clearAllUserState()
  // 先摘掉 WS handler 再断开：否则重新登录后新旧 handler 叠加，一条推送触发多次刷新
  detachWsHandler()
  configStore.logout()
  ws.disconnect()
  router.replace('/auth')
}
function confirmAction() {
  if (confirmCallback) {
    confirmCallback()
    confirmCallback = null
  }
  showModalType.value = ''
}
</script>

<template>
  <div class="app-shell">
    <!-- Clearline 自定义标题栏（decorations:false）：品牌 + 面包屑 + Ctrl+K 命令栏 + AI/明暗/通知 + 窗口控制 -->
    <TitleBar
      :current-sub="currentSub"
      :ai-enabled="aiEnabled"
      :ai-open="aiSidebarOpen"
      :unread-count="notif.unreadCount.value"
      :sidebar-open="sidebarOpen"
      @open-search="commandPaletteOpen = true"
      @toggle-ai="toggleAiPanel"
      @toggle-sidebar="sidebarOpen = !sidebarOpen"
      @navigate="switchSub"
    />
    <div class="app-body">
      <AppSidebar
        :sidebar-open="sidebarOpen"
        :current-sub="currentSub"
        :items-count="clip.mainTotalItems.value"
        :user-name="configStore.user.name"
        :user-plan="configStore.user.plan"
        :user-email="configStore.user.email"
        :user-avatar-url="userAvatarUrl"
        :ai-open="aiSidebarOpen"
        @toggle="sidebarOpen = !sidebarOpen"
        @navigate="switchSub"
        @open-ai="toggleAiPanel"
        @open-modal="openModal"
        @logout="handleLogout"
      />

      <main class="main-content">
        <!-- CO-21 维护模式横幅：维护期间轮询与自动同步已暂停（服务端 503 强制兜底） -->
        <Transition name="banner-collapse">
          <div v-if="maintenanceOn" class="banner-clip">
            <div class="maintenance-banner" role="alert">
              <AlertTriangle :size="16" :stroke-width="2" />
              <span>{{ t('maintenance_banner') }}</span>
            </div>
          </div>
        </Transition>
        <!-- 启动自动检查发现更新：非阻塞提示条；强制更新时不可跳过（无「稍后」） -->
        <Transition name="banner-collapse">
          <div v-if="startupUpdate" class="banner-clip">
            <div
              class="update-banner"
              :class="{ 'update-banner--force': startupUpdate.forceUpdate }"
              role="status"
            >
              <AlertTriangle
                v-if="startupUpdate.forceUpdate"
                :size="16"
                :stroke-width="2"
                class="update-banner-icon"
              />
              <span class="update-banner-text">
                {{ t('sg_update_found', { v: startupUpdate.version }) }}
                <span v-if="startupUpdate.forceUpdate" class="update-banner-force">{{ t('sg_update_force_hint') }}</span>
              </span>
              <button
                class="announcement-btn announcement-btn--primary"
                :disabled="installingStartupUpdate"
                @click="installStartupUpdate"
              >
                {{ t('btn_install') }}
              </button>
              <button
                v-if="!startupUpdate.forceUpdate"
                class="announcement-btn"
                :disabled="installingStartupUpdate"
                @click="dismissStartupUpdate"
              >
                {{ t('btn_later') }}
              </button>
            </div>
          </div>
        </Transition>
        <!-- CO-35 公告横幅：最新一条 persistent 未读公告，可关闭（记忆到 localStorage） -->
        <Transition name="banner-collapse">
          <div v-if="bannerAnnouncement" class="banner-clip">
            <div class="announcement-banner" role="status">
              <Megaphone :size="16" :stroke-width="2" class="announcement-banner-icon" />
              <span class="announcement-banner-title">{{ bannerAnnouncement.title }}</span>
              <span class="announcement-banner-content">
                <span class="announcement-marquee">
                  <span class="announcement-marquee-track">
                    <span class="announcement-marquee-text">{{ bannerAnnouncement.content }}</span>
                    <span class="announcement-marquee-text" aria-hidden="true">{{ bannerAnnouncement.content }}</span>
                  </span>
                </span>
              </span>
              <button class="announcement-btn" @click="openAnnouncementList">
                {{ t('ann_view_all', '查看全部') }}
              </button>
              <button class="announcement-btn announcement-btn--primary" @click="dismissAnnouncementBanner">
                {{ t('ann_got_it', '我知道了') }}
              </button>
            </div>
          </div>
        </Transition>
        <!-- 主内容区：KeepAlive 保活 + 纯入场 CSS 动画。不用外层 Transition mode="out-in"，
             避免与异步组件（defineAsyncComponent）交接时卡在离场中间态导致内容区整片空白。 -->
        <KeepAlive :max="4">
          <component
            :is="activeViewComponent"
            :key="activeViewKey"
            :class="{ 'view-enter': true }"
            v-bind="activeViewProps"
            v-on="activeViewListeners"
          />
        </KeepAlive>
        <!-- 订阅页面已砍（2026-09-19 用户裁定）：与「选择套餐」弹窗重复；
           套餐管理（升级/退款）收进个人资料页，升级入口保留在头像菜单与账号区 -->
        <SyncStatusDock :ws-connected="ws.connected.value" :ws-registered="ws.registered.value" />
      </main>

      <!-- AI 面板：老版行为——右侧常驻侧栏（流内子项），打开时挤压内容区而非覆盖；
           常驻面板不会因点击内容区意外关闭。view 传入当前页面上下文（#229）。
           enable_ai_agent 关闭：面板不挂载，快捷键/侧栏入口均已守卫。 -->
      <AiChatPanel
        v-if="aiEnabled"
        :open="aiSidebarOpen"
        :view="currentSub"
        @close="aiSidebarOpen = false"
        @open-settings="openAiSettings"
      />
    </div>
  </div>

  <CommandPalette
    :open="commandPaletteOpen"
    @close="commandPaletteOpen = false"
    @navigate="
      (sub) => {
        switchSub(sub)
      }
    "
    @toggle-ai="toggleAiPanel"
    @open-quick-paste="toggleQuickPaste"
    @toggle-theme="toggleMode"
  />
  <QuickPastePanel
    :open="showQuickPaste"
    @close="showQuickPaste = false"
    @new-clip="openNewClipDialog"
  />

  <!-- 定向推送接收确认：绝不静默覆盖本机剪贴板，用户确认后才写入 -->
  <ModalDialog
    :open="!!incomingDirectItem"
    :title="tf('direct_send_title', '收到设备推送的剪贴内容')"
    max-width="480px"
    @close="incomingDirectItem = null"
  >
    <p style="font-size: 12px; color: var(--text-tertiary); margin-bottom: 10px">
      {{ tf('direct_send_preview_label', '预览内容（已同步到剪贴板历史）') }}
    </p>
    <div
      style="padding: 12px; background: var(--bg-hover); border-radius: var(--radius-sm); font-size: 13px; color: var(--text-primary); max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word"
    >
      {{
        incomingDirectItem?.protectionLevel && incomingDirectItem.protectionLevel !== 'none'
          ? tf('direct_send_protected_hint', '该条目受密码保护，确认后请按提示解锁')
          : incomingDirectItem?.contentPreview || tf('direct_send_encrypted_hint', '该条目为加密或图片/文件内容，确认后拉取写入')
      }}
    </div>
    <template #footer>
      <button type="button" class="pin-btn-cancel" @click="incomingDirectItem = null">{{ t('cancel_btn') }}</button>
      <button
        type="button"
        class="pin-btn-primary"
        @click="
          async () => {
            const id = incomingDirectItem?.id
            incomingDirectItem = null
            if (id) {
              const ok = await clip.autoCopyRemoteItem(id)
              toast.show(
                ok ? tf('direct_send_copied', '已写入本机剪贴板，可直接粘贴') : tf('direct_send_needs_open', '内容已同步到列表，点击即可复制'),
                ok ? 'success' : 'info',
              )
            }
          }
        "
      >
        {{ tf('direct_send_write_btn', '写入本机剪贴板') }}
      </button>
    </template>
  </ModalDialog>

  <!-- 新建文本剪贴弹窗（与快速粘贴历史分离） -->
  <ModalDialog
    :open="showNewClipDialog"
    :title="t('new_clip') || '新建剪贴'"
    max-width="520px"
    @close="showNewClipDialog = false"
  >
    <textarea
      v-model="newClipText"
      class="new-clip-textarea"
      rows="6"
      :placeholder="currentLang === 'en' ? 'Type text to sync…' : '输入要同步的文本内容…'"
      data-autofocus
      @keydown.enter.ctrl.prevent="submitNewClip"
      @keydown.enter.meta.prevent="submitNewClip"
    />
    <template #footer>
      <button type="button" class="pin-btn-cancel" @click="showNewClipDialog = false">
        {{ t('cancel_btn') || (currentLang === 'en' ? 'Cancel' : '取消') }}
      </button>
      <button
        type="button"
        class="pin-btn-primary"
        :disabled="!newClipText.trim() || newClipSaving"
        @click="submitNewClip"
      >
        {{
          newClipSaving
            ? currentLang === 'en'
              ? 'Creating…'
              : '创建中…'
            : currentLang === 'en'
              ? 'Create & Sync'
              : '创建并同步'
        }}
      </button>
    </template>
  </ModalDialog>

  <!-- 复制剪贴板后 AI 摘要浮窗（AI 关闭时一并隐藏） -->
  <AiSummaryFloat v-if="aiEnabled" />

  <ModalManager
    v-if="modalManagerEverOpened"
    :show-modal-type="showModalType"
    :show-forgot-pwd="showForgotPwd"
    :preview-item="previewItem"
    :preview-type="previewType"
    :confirm-message="confirmMessage"
    :version-item-id="versionItemId"
    @close-modal="closeModal"
    @close-forgot-pwd="showForgotPwd = false"
    @close-preview="closePreview"
    @confirm-action="confirmAction"
    @switch-modal="openModal"
    @show-pin-dialog="onShowPinDialog"
    @show-pin-setup="onShowPinSetup"
    @toggle-sensitive="onToggleSensitive"
  />

  <!-- PIN Verification Dialog -->
  <MotionOverlay
    :open="showPinDialog"
    max-width="380px"
    backdrop-class="pin-overlay"
    panel-class="pin-dialog"
    :aria-label="pinNoPinSet ? '设置 PIN' : 'PIN 验证'"
    @close="closePinDialog"
  >
      <div class="pin-dialog-header">
        <Lock :size="18" />
        <span>{{ pinNoPinSet ? t('pin_setup_title') || '请先设置 PIN' : t('pin_title') || 'PIN 验证' }}</span>
      </div>
      <p v-if="pinNoPinSet" class="pin-dialog-hint">{{ t('pin_setup_hint') || '查看/复制敏感数据需要先设置 PIN' }}</p>
      <p v-else class="pin-dialog-hint">{{ t('pin_hint') || '请输入 PIN 以查看/复制敏感数据' }}</p>
      <!-- Countdown timer (shown during PIN verification) -->
      <div v-if="!pinNoPinSet && pinCountdown > 0" class="pin-countdown">
        {{ t('pin_countdown', { s: pinCountdown }) || `PIN 验证剩余 ${pinCountdown} 秒` }}
      </div>
      <!-- PIN input (hidden when no PIN set) -->
      <input
        v-if="!pinNoPinSet"
        v-model="pinInput"
        type="password"
        inputmode="numeric"
        maxlength="6"
        class="pin-input"
        :placeholder="t('pin_placeholder') || '输入 PIN'"
        @keyup.enter="verifyPin"
      />
      <div v-if="pinError" class="pin-error">{{ pinError }}</div>
      <div class="pin-dialog-actions">
        <!-- Plain HTML buttons to avoid Button component rendering issues -->
        <button class="pin-btn-cancel" @click="closePinDialog">{{ t('cancel_btn') }}</button>
        <template v-if="pinNoPinSet">
          <button class="pin-btn-primary" @click="goToSettings">{{ t('pin_go_settings') || '前往设置' }}</button>
        </template>
        <template v-else>
          <button
            class="pin-btn-primary"
            :class="{ 'pin-btn-primary--active': pinInput && !pinVerifying }"
            @click="verifyPin"
          >
            {{ pinVerifying ? t('verifying') || '验证中...' : t('pin_verify_btn') || '验证' }}
          </button>
        </template>
      </div>
  </MotionOverlay>

  <!-- CO-35 全部公告弹窗：打开即逐条上报已读回执（fire-and-forget） -->
  <MotionOverlay
    :open="showAnnouncementList"
    max-width="520px"
    backdrop-class="ann-overlay"
    panel-class="ann-dialog"
    :aria-label="t('ann_list_title', '公告')"
    @close="showAnnouncementList = false"
  >
      <div class="ann-dialog-header">
        <Megaphone :size="18" />
        <span>{{ t('ann_list_title', '公告') }}</span>
        <button class="ann-close" :title="t('common_close') || '关闭'" @click="showAnnouncementList = false">
          <X :size="16" />
        </button>
      </div>
      <div class="ann-dialog-body">
        <div v-if="ann.loading.value && ann.announcements.value.length === 0" class="ann-empty">
          {{ t('ai_loading', '加载中…') }}
        </div>
        <div v-else-if="ann.announcements.value.length === 0" class="ann-empty">
          {{ t('ann_empty', '暂无公告') }}
        </div>
        <article v-for="a in ann.announcements.value" :key="a.id" class="ann-item">
          <div class="ann-item-head">
            <span class="ann-item-title">{{ a.title }}</span>
            <span class="ann-item-time">{{ formatAnnouncementTime(a.sentAt) }}</span>
          </div>
          <p class="ann-item-content">{{ a.content }}</p>
        </article>
      </div>
  </MotionOverlay>

  <!-- First-run experience -->
  <OnboardingView v-if="showOnboarding" @complete="onOnboardingComplete" />
  <CoachMarks v-if="showCoachMarks && !showOnboarding" @complete="onCoachMarksComplete" />

  <!-- Satisfaction Survey (shows after 7 days, once per 30 days) -->
  <SatisfactionSurvey />
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg-base);
  position: relative;
}
/* AI 面板是 .app-body 的第三个流内子项（侧栏 | 内容 | AI 侧栏）：
   打开时以定宽挤压内容区（老版行为），关闭时宽度归 0，不覆盖内容。 */
.app-body > :deep(.ai-panel) {
  flex: none;
}
/* 标题栏之下的主体行：侧栏 + 内容区 */
.app-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.main-content {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
/* CO-21 维护横幅：内容区顶部全宽警示条，用现有 warning 色板变量适配全部主题 */
.maintenance-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 9px 16px;
  background: var(--warning-bg);
  color: var(--warning);
  border-bottom: 1px solid var(--warning);
  font-size: 13px;
  font-weight: 500;
}
/* CO-21：横幅存在时视图区让出其高度（视图根元素弹性填充剩余空间；
   banner-clip 为过渡包裹层不撑高） */
.main-content > .view-enter {
  flex: 1;
  min-height: 0;
  min-width: 0;
  width: 100%;
}
.banner-clip {
  flex-shrink: 0;
  overflow: hidden;
}
.banner-collapse-enter-active,
.banner-collapse-leave-active {
  transition:
    max-height 200ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 180ms ease;
}
.banner-collapse-enter-from,
.banner-collapse-leave-to {
  max-height: 0;
  opacity: 0;
}
.banner-collapse-enter-to,
.banner-collapse-leave-from {
  max-height: 80px;
  opacity: 1;
}
/* 视图入场动画：仅在新组件挂载帧播放一次，终态自然回到 opacity:1/transform:none（不用 fill-mode:both/forwards），
   即使切到 KeepAlive 缓存的子页也不会留下 opacity:0 的状态。 */
.main-content > .view-enter {
  animation: view-enter-in 180ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
}
@keyframes view-enter-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
:global(html.reduce-motion) .main-content > .view-enter {
  animation: none !important;
  opacity: 1 !important;
  transform: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .main-content > .view-enter {
    animation: none !important;
    opacity: 1 !important;
    transform: none !important;
  }
}
/* 启动自动检查更新提示条：非阻塞，与公告横幅同一套布局语言 */
.update-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  padding: 8px 16px;
  background: var(--accent-bg);
  color: var(--accent);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  font-size: 13px;
}
.update-banner--force {
  background: var(--warning-bg);
  color: var(--warning);
  border-bottom-color: var(--warning);
}
.update-banner-icon {
  flex-shrink: 0;
}
.update-banner-text {
  flex: 1;
  min-width: 0;
  font-weight: 500;
}
.update-banner-force {
  margin-left: 8px;
  font-size: 12px;
  font-weight: 400;
}
/* CO-35 公告横幅：内容区顶部全宽提示条，用 accent 色板与维护警示条（warning）区分 */
.announcement-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  padding: 8px 16px;
  background: var(--accent-bg);
  color: var(--accent);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  font-size: 13px;
}
.announcement-banner-icon {
  flex-shrink: 0;
}
.announcement-banner-title {
  font-weight: 600;
  white-space: nowrap;
}
.announcement-banner-content {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  color: var(--text-secondary);
}
/* AN-05 跑马灯：内容复制两份无缝循环滚动，比静态省略号醒目；
   悬停暂停便于阅读；reduce-motion（设置页「减少动画」）下静止显示 */
.announcement-marquee {
  display: block;
  width: 100%;
  overflow: hidden;
  mask-image: linear-gradient(to right, transparent, black 3%, black 97%, transparent);
  -webkit-mask-image: linear-gradient(to right, transparent, black 3%, black 97%, transparent);
}
.announcement-marquee-track {
  display: inline-flex;
  white-space: nowrap;
  animation: announcement-marquee 32s linear infinite;
  will-change: transform;
}
.announcement-marquee-text {
  padding-right: 72px;
}
.announcement-marquee-track:hover {
  animation-play-state: paused;
}
@keyframes announcement-marquee {
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(-50%);
  }
}
:global(html.reduce-motion) .announcement-marquee-track {
  animation: none;
  /* 静止时仍完整展示首份内容（不滚动也不省略） */
}
.announcement-btn {
  flex-shrink: 0;
  padding: 4px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}
.announcement-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.announcement-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.announcement-btn--primary {
  border-color: var(--accent);
  background: var(--accent);
  color: white;
}
.announcement-btn--primary:hover {
  opacity: 0.9;
  background: var(--accent);
  color: white;
}

/* CO-35 全部公告弹窗：复用 PIN 弹窗的遮罩/卡片骨架 */
.ann-overlay {
  z-index: var(--z-toast);
}
.ann-dialog {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-xl);
  width: 100%;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-modal);
  overflow: hidden;
}
.new-clip-textarea {
  width: 100%;
  resize: vertical;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.6;
}
.ann-dialog-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-default);
  font-size: 16px;
  font-weight: 600;
  flex-shrink: 0;
}
.ann-close {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.ann-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.ann-dialog-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ann-empty {
  font-size: 13px;
  color: var(--text-tertiary);
  text-align: center;
  padding: 28px 0;
}
.ann-item {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 12px 14px;
}
.ann-item-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.ann-item-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.ann-item-time {
  font-size: 11.5px;
  color: var(--text-tertiary);
  white-space: nowrap;
}
.ann-item-content {
  margin: 6px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}
.btn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: transparent;
  border: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.btn-icon:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* PIN Verification Dialog */
.pin-overlay {
  z-index: var(--z-toast);
}
.pin-dialog {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-xl);
  padding: 28px;
  width: 100%;
  box-shadow: var(--shadow-modal);
}
.pin-dialog-header {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 8px;
}
.pin-dialog-hint {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 20px;
  line-height: 1.5;
}
.pin-input {
  width: 100%;
  height: 40px;
  text-align: center;
  font-size: 18px;
  letter-spacing: 6px;
}
.pin-error {
  font-size: 12px;
  color: var(--danger);
  margin-top: 8px;
  text-align: center;
}
.pin-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}
.pin-btn-cancel {
  padding: 8px 18px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}
.pin-btn-cancel:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.pin-btn-primary {
  padding: 8px 18px;
  border-radius: var(--radius-md);
  border: none;
  background: var(--accent);
  color: white;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}
.pin-btn-primary:hover {
  opacity: 0.9;
}
.pin-btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.pin-btn-primary--active {
  opacity: 1;
}
.pin-countdown {
  font-size: 12px;
  color: var(--text-tertiary);
  text-align: center;
  margin-top: 8px;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes ai-panel-pop {
  from {
    opacity: 0;
    transform: translateY(0) scale(1);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
</style>
