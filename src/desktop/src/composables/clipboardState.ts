import { ref, computed, reactive } from 'vue'
import { clearMemoryQuerySnapshots } from '@/services/cache/querySnapshotCache'

export interface ClipItem {
  id: string
  type: 'text' | 'image' | 'file' | 'link'
  content: string
  preview?: string
  source?: string
  deviceName?: string
  timestamp: number
  selected?: boolean
  isFavorite?: boolean
  favoritedAt?: number
  contentSize?: number
  metadata?: any
  // === 高级搜索 / 条目级密码 字段 ===
  sourceDeviceId?: string
  tags?: string[]
  isProtected?: boolean
  // === 归档字段 ===
  isArchived?: boolean
  pinned?: boolean
  // === 用户侧自动过期字段 ===
  expiresAt?: string | null
  // === 富内容 / OCR / 内容版本（T3 冻结契约） ===
  ocrText?: string
  contentKind?: 'text' | 'code' | 'color' | 'link' | 'image' | 'file'
  contentVersion?: string
}

// === SINGLETON STATE - module-level refs shared across all callers ===
export type ClipboardFilter = 'all' | 'text' | 'images' | 'links' | 'files' | 'favorites'
const VALID_FILTERS: ClipboardFilter[] = ['all', 'text', 'images', 'links', 'files', 'favorites']
const CLIPBOARD_FILTER_KEY = 'clipsync-clipboard-filter'

function loadSavedFilter(): ClipboardFilter {
  try {
    const saved = localStorage.getItem(CLIPBOARD_FILTER_KEY)
    if (saved && VALID_FILTERS.includes(saved as ClipboardFilter)) return saved as ClipboardFilter
  } catch {
    /* ignore */
  }
  return 'all'
}

export function persistFilter(f: ClipboardFilter) {
  try {
    localStorage.setItem(CLIPBOARD_FILTER_KEY, f)
  } catch {
    /* ignore */
  }
}

export const items = ref<ClipItem[]>([])
export const searchQuery = ref('')
export const activeFilter = ref<ClipboardFilter>(loadSavedFilter())
export const batchMode = ref(false)
export const polling = ref(false)
export const loading = ref(false)
// SWR 后台校验中：已有列表/快照展示时不闪骨架，由细进度线或状态点呈现
export const isRevalidating = ref(false)
// 最近一次非 append 请求命中的游标（供 loadMore 使用）
export const currentNextCursor = ref<string | null>(null)
export const activeQueryKey = ref('')
// 分页状态 — 解决"删除后刷新总是固定 50 条"的感知问题。
// 后端是硬删（已验证），但前端每次只拉 page1(limit50)，删除可见项后旧条目滚入 page1，
// 让人以为删除没生效。改为：展示服务器总数 + "加载更多"按钮拉取后续分页。
export const currentPage = ref(1)
export const pageSize = ref(50)
// 当前视图：'all' = 主列表（默认隐藏已归档），'archive' = 仅归档视图。
// 用 module-level ref 让 setFilter/loadMore/clearAdvancedFilters 自动沿用当前视图，
// 避免切到归档视图后切换分类竟把非归档数据拉进来。
export const currentView = ref<'all' | 'archive'>('all')
// Clearline 页内视图分段（时间流/仅收藏/归档）：提升为全局状态，
// 让所有刷新路径（轮询/同步完成后的无参 loadClipboardItems）都沿用当前分段，
// 而不是把「仅收藏」悄悄刷回时间流。
export const clipViewSeg = ref<'timeline' | 'fav' | 'archive'>('timeline')
export const totalItems = ref(0)
// 主剪贴板视图（非归档）的总数，用于侧边栏计数稳定显示：
// 归档视图拉取时只更新 totalItems，不覆盖 mainTotalItems，避免侧边栏「剪贴板」数字跳到归档数量。
export const mainTotalItems = ref(0)
// 列表加载失败状态：非空表示"请求失败"，与"服务器确实没有数据"区分开。
// 之前失败只弹 toast、界面落空态，用户无法区分断网和真的没有记录，也没有重试入口。
export const loadError = ref<string | null>(null)
export const loadingMore = ref(false)
// === 死设置接线（B8）===
// 兜底轮询间隔（ms）。由 HomeView 依据 configStore.syncInterval（单位：分钟）写入：
// 0 = 纯事件驱动，不再兜底轮询。此前该值硬编码为 10s，syncInterval 形同虚设。
export const pollIntervalMs = ref(10_000)
// 本地列表保留上限（条）。0 / 负数 = 不裁剪。由 HomeView 依据 configStore.maxHistory 写入。
// 注意：上限只裁剪「本地持有」的条目，不改写 totalItems（服务端真实总数），
// 否则侧边栏计数会随设置变化而跳动。
export const maxHistoryCap = ref(0)
function effectiveHistoryCap(): number {
  return maxHistoryCap.value > 0 ? maxHistoryCap.value : Number.POSITIVE_INFINITY
}
// 达到本地上限后不再显示"加载更多"：否则按钮点了会 append 一页再被裁掉，
// 表现为"点了没反应"。
export const hasMore = computed(
  () => totalItems.value > 0 && items.value.length < Math.min(totalItems.value, effectiveHistoryCap()),
)

// === 高级搜索筛选（device / date range）===
// 与 activeFilter/searchQuery 同理，使用 module-level ref 让筛选面板双向绑定，
// 并由 loadClipboardItems 读取它们拼接到后端查询参数。
export const advancedFilters = ref<{
  deviceId: string
  dateFrom: string
  dateTo: string
}>({
  deviceId: '',
  dateFrom: '',
  dateTo: '',
})

export const recentUploadHashes = new Map<string, number>()
export const HASH_TTL = 30000 // 30s dedup window — covers monitor event + fallback poll + any retries

// === ClipSync 内部复制去重（精确内容匹配） ===
// 用户铁律：从 ClipSync UI 复制任何条目，都不应再次产生重复记录。
// 策略1: 时间戳跳过（复制后短时间内不处理剪贴板变化）
// 策略2: 精确内容匹配（复制时记录会写入剪贴板的内容/文件路径，monitor 检测到匹配内容时跳过）
// ESM 不允许给导入的 let 赋值，故读取侧直接 import skipPollUntil（live binding），
// 写入侧统一走 setter。
export let skipPollUntil = 0
export function setSkipPollUntil(v: number) {
  skipPollUntil = v
}
// 初始加载后跳过轮询，防止系统剪贴板内容被重新上传
export let initialLoadDone = false
export function setInitialLoadDone(v: boolean) {
  initialLoadDone = v
}

export const filteredItems = computed(() => {
  let result = items.value
  if (activeFilter.value !== 'all') {
    result = result.filter((i) => {
      if (activeFilter.value === 'text') return i.type === 'text'
      if (activeFilter.value === 'images') return i.type === 'image'
      if (activeFilter.value === 'links') return i.type === 'link'
      if (activeFilter.value === 'files') return i.type === 'file'
      return true
    })
  }
  // 搜索词由后端全文检索过滤（GET /api/clipboard?search=...），前端不再二次过滤，
  // 避免"只搜到已加载的本地数据"的问题。
  return result
})

export const selectedCount = computed(() => items.value.filter((i) => i.selected).length)
export const allSelected = computed(
  () => filteredItems.value.length > 0 && filteredItems.value.every((i) => i.selected),
)

export function toggleSelectAll() {
  const shouldSelect = !allSelected.value
  // 不可变更新：替换整个 items 数组中 filteredItems 对应项的引用，
  // 确保 Vue 3 检测到变化并触发所有依赖它的 computed/子组件重渲染。
  // （直接修改 i.selected 属性在边界情况下可能不触发 Checkbox 重渲染）
  const selectedIds = new Set(filteredItems.value.map((i) => i.id))
  items.value = items.value.map((item) => (selectedIds.has(item.id) ? { ...item, selected: shouldSelect } : item))
}

export function clearSelection() {
  items.value.forEach((i) => {
    i.selected = false
  })
}

// === 动效标记：新条目滑入 & 复制闪反馈（纯渲染信号，非业务状态）===
// 必须用 reactive Map：行组件的 class 绑定读 is*()，标记写入要能触发行重渲染，
// 否则已挂载的行（复制闪反馈场景）永远看不到新标记。
// 窗口过期在 mark 时统一修剪（渲染期只读，避免 render 期间变更触发循环），
// 登出由 resetClipboardState 清空。
const ROW_ENTER_WINDOW_MS = 1600
const ROW_COPIED_WINDOW_MS = 1200
const recentArrivals = reactive(new Map<string, number>())
const copiedFlashes = reactive(new Map<string, number>())

function pruneExpired(map: Map<string, number>, windowMs: number) {
  const now = Date.now()
  for (const [k, at] of map) {
    if (now - at > windowMs) map.delete(k)
  }
}

export function markRecentArrival(id: string) {
  recentArrivals.set(id, Date.now())
  pruneExpired(recentArrivals, ROW_ENTER_WINDOW_MS)
}

export function markCopiedFlash(id: string) {
  copiedFlashes.set(id, Date.now())
  pruneExpired(copiedFlashes, ROW_COPIED_WINDOW_MS)
}

export function isRowEntering(id: string): boolean {
  const at = recentArrivals.get(id)
  return at !== undefined && Date.now() - at <= ROW_ENTER_WINDOW_MS
}

export function isCopiedFlashing(id: string): boolean {
  const at = copiedFlashes.get(id)
  return at !== undefined && Date.now() - at <= ROW_COPIED_WINDOW_MS
}

/** 登出/换号：清空列表与分页/筛选/去重等全部模块级剪贴板状态，防止跨用户残留 */
export function resetClipboardState() {
  items.value = []
  searchQuery.value = ''
  activeFilter.value = 'all'
  batchMode.value = false
  loading.value = false
  isRevalidating.value = false
  currentNextCursor.value = null
  activeQueryKey.value = ''
  loadingMore.value = false
  currentPage.value = 1
  totalItems.value = 0
  mainTotalItems.value = 0
  currentView.value = 'all'
  clipViewSeg.value = 'timeline'
  loadError.value = null
  advancedFilters.value = { deviceId: '', dateFrom: '', dateTo: '' }
  clearMemoryQuerySnapshots()
  recentUploadHashes.clear()
  recentArrivals.clear()
  copiedFlashes.clear()
  setSkipPollUntil(0)
  setInitialLoadDone(false)
}
