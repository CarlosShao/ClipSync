# T4 — 桌面壳保活、全弹层退场动效、统一快速粘贴、版本 Diff 与同步状态 Dock

## 独占写文件
- `src/desktop/src/App.vue`
- `src/desktop/src/views/HomeView.vue`
- `src/desktop/src/views/QuickPasteStandalone.vue`
- `src/desktop/src/components/QuickPastePanel.vue`（仅非 Tauri fallback 或兼容壳）
- `src/desktop/src/components/modals/**`（含 `ModalManager.vue`、`VersionHistoryModal.vue`、`modal-shared.css` 等）
- `src/desktop/src/components/ui/ModalDialog.vue`
- `src/desktop/src/components/ui/confirm-dialog/ConfirmDialog.vue`（及该目录内新增配套文件）
- 新建 `src/desktop/src/components/ui/MotionOverlay.vue`（或放 `components/ui/overlay/` 下新目录）
- 新建 `src/desktop/src/components/sync/**`（同步状态 Dock）
- 新建 `src/desktop/src/components/fx/StatusMark.vue`、`BlurText.vue`、`HoldButton.vue`（vendor 自本地 vue-bits 或 registry；**只准新建这三个文件**，不得改其它 `fx/*` 或 `fx/README.md`，fx README 变更写在你的报告里由主会话/T5 汇总）
- `src/desktop/src/lib/tauri.ts`（只新增/修改 QP 相关 wrapper，不删其它导出）
- `src/desktop/src-tauri/src/lib.rs`（只改快速粘贴 QP 窗口/命令相关区段，约 2070–2165 行及 command handler 注册区，不动剪贴板监听、支付、更新等其它 Rust 逻辑）
- 测试：只新增 `src/desktop/src/components/modals/__tests__/uxOverlay*.test.ts` 或 `components/sync/__tests__/*.test.ts`、`components/ui/**/__tests__/motionOverlay*.test.ts`（只建自己新测试文件）。

严禁改：`components/clipboard/**`、`components/settings/**`、`components/layout/**`、`components/auth/**`、`styles/**`、`composables/useClipboard.ts`、`clipboardLoad.ts`、`clipboardState.ts`、`clipboardCache.ts`、`api/client.ts`、`locales/*.json`、`types/index.ts`、`package.json`/lockfile（不改 Rust Cargo.toml）。

## 必做项

### 1. 通用退场与无障碍动效
- 新建 `MotionOverlay.vue`：Teleport 到 body，`<Transition>` 包住遮罩，`inner` 插槽支持 `panelClass` / `maxWidth` / `ariaLabel`；open 期间 Esc 关闭（emit `close`）、遮罩 `@click.self` 关闭（可 prop `closeOnBackdrop` 默认 true）、Tab 焦点循环、打开记录 `document.activeElement` 并在退场结束后归还焦点（不要在 `watch(open)` 一 false 就立即把焦点还给底层导致视觉/键盘跳动，可在 leave 完成后或 nextTick 合理处理）。
- 动效用 CSS Transition（`.motion-overlay-enter-active` / `leave-active`），遮罩 opacity 200ms/150ms，面板 translateY(10px)+scale(0.97)+opacity 240ms 入、160ms 出，曲线 `var(--ease, cubic-bezier(0.22,1,0.36,1))`。消费 `useReducedMotion`：开启时去掉位移、缩放和 blur，只保留极短 opacity。不永久保留 `will-change`。
- 重构 `ModalDialog.vue` 基于 `MotionOverlay`（保留原 props `open/title/maxWidth`、emit `close`、slot default/footer 与 class `.modal-backdrop`/`.modal-panel` 兼容样式钩子；标题 id 加唯一后缀或用 `useId` 避免多个 ModalDialog 同页重复 id）。删除 scoped 里旧的 `animation: fadeIn/slideUp`。
- 重构 `ConfirmDialog.vue` 基于 `MotionOverlay`（保留 props/emits 完全不变），保留 open 时 Esc 取消与点击遮罩取消；注意与父级 Esc 层级栈协调（不要同时触发多层关闭）。

### 2. ModalManager 与假开关治理
- `HomeView.vue`：引入 `modalManagerEverOpened = ref(false)`（或更简洁在首次 modal/preview 激活后永久 true 的 computed/ref），`<ModalManager v-if="modalManagerEverOpened">` 替换原来 `v-if="modalManagerActive"` 的立即卸载，使内部 `ModalDialog :open="false"` 能播退场。`modalManagerActive` 仍控制首次触发加载异步 chunk。
- `ModalManager.vue`：重型 `DocPreviewModal`、`ImagePreviewModal`、`PricingPaymentModals`、`BillingModal`、`QrPairingModals` 等改 `defineAsyncComponent`；非激活类型的弹窗组件加 `v-if` 包裹与内部 Transition 协调——原则：如果子组件根是单个 `ModalDialog`（其内部已有 Transition）且没有昂贵 mounted 请求，保持挂载但将重型列表/预览数据内部按 open 懒加载；优先对 `DocPreviewModal`、`ImagePreviewModal`、二维码/支付二维码等明确按条件懒挂载，切换弹窗时不实例化所有无关弹窗。
- 移除 `ModalManager.vue` 弹窗里的本地假 `twoFA` Switch（不要写 localStorage `twoFA`），Security 区块改为说明文字“两步验证由服务端会话保护，请前往安全设置完成验证与开关”+ 按钮“前往安全设置”。按钮点击执行 SPEC §9.2 契约：
  - `sessionStorage.setItem('clipsync-pending-settings-section', JSON.stringify({ section: 'privacy', subPage: 'security' }))`
  - `window.dispatchEvent(new CustomEvent('clipsync:open-settings-section', { detail: { section: 'privacy', subPage: 'security' } }))`
  - `emit('close-modal')`
  （若 `notifications` 弹窗里的开关已接 `savePreference` 后端同步，保留真实同步逻辑；未接后端的安全类假项不要装真实。）
- 修主题预览配色错配（`themes` 弹窗）：内联 `style` 按每个主题明确映射 `{ bg, surface, text, accent }` 四色（不再用 default 分支统一 `#FEFEFE` 渐变配白字），或简化为 4 套皮肤入口跳设置主题页。`useTheme` 的 `allThemes` 可能由 T5 收敛成 4 项，模板循环要兼容任意长度，不硬编码 index。
- 检查 `VersionHistoryModal.vue` 之外其它子弹窗（`ShortcutsModal`、`SessionsModal` 等）如果接收 `showModalType` 字符串，确认 `open` prop 传入正确布尔值。

### 3. 版本 Diff 时间线（`VersionHistoryModal.vue`）
- 先读 `src/server/src/utils/versionManager.js` 和 `src/server/src/routes/versions.js` 及现有 `VersionHistoryModal.vue` 获取详情 API 格式（详情含 `contentEncrypted` 字段，历史命名可能是明文；若服务端加密存储按现有前端解密逻辑处理，不展示密文）。
- 保留原版本列表，增加“版本对比”视图切换：左侧/下拉选基准版本 A 和目标版本 B（默认最近两个版本或 A=所选历史版、B=当前最新版/最新一版），调用已有详情 API 拉两份正文（并发缓存到 Map 避免来回切换重复请求）。
- 用已安装 `jsdiff` 的 `diffLines`（或 `diffWordsWithSpace`）计算，**纯 JS 计算放异步 nextTick / setTimeout 分片避免超长文本卡 UI**，限制单版本用于 diff 的文本长度如 200,000 字符超出提示分段/仅预览前部。渲染行数组用纯文本插值（严禁 `v-html`）：新增行浅绿背景、删除行浅红背景 + 删除线（语义色 token，暗色适配），支持“行内对比 / 左右双栏”切换（窄弹窗宽度自动行内，可扩大弹窗 maxWidth 如 `min(960px, 92vw)`）。
- 恢复版本按钮保留原有二次确认和恢复 API；恢复成功后 emit 关闭并 dispatch `clipsync:clipboard-refresh` 或直接 toast 提示已恢复（HomeView 已有 WS `clipboard_updated` 局部更新）。

### 4. HomeView 子页保活与切换过渡
- 把剪贴板、收藏、模板、设置、个人资料、设备、通知用 `<KeepAlive :max="7">` 包裹并配合 `<Transition name="page-swap" mode="out-in">`（180ms 入、120ms 出，opacity + translateY 4px，reduced motion 只 opacity）。为了 KeepAlive 真正缓存：
  - 用 `<component :is="activeViewComponent" :key="activeViewKey" v-bind="activeViewProps" v-on="activeViewListeners">` 或显式 `<template>` 内 `<KeepAlive><component .../></KeepAlive>`。注意 `ClipboardView` 在 clipboard 与 archive 间可共用 key `'clipboard'`（靠已有 mode watch 切分段，不重复挂载）或不同 key 各自缓存——选稳定且不丢状态的方式，并确保 props/emit 与原 v-if 链完全一致。
  - 检查 `SettingsView` 被 KeepAlive 缓存后通过 sessionStorage 跳指定分节仍能响应（T5 会同时监听 `clipsync:open-settings-section` 事件，你只需在收到事件时 `switchSub('settings')`，事件保留给 T5 消费；若 SettingsView 已激活再切回时不触发 onMounted，因此 dispatch 的 CustomEvent 必须能被 KeepAlive 下未激活的组件通过 `onActivated` 或常驻监听处理——你在 T4 的 HomeView 里也监听该 CustomEvent 并把它暂存到 `window.__pendingSettingsSection` 或直接 sessionStorage，切换 nextTick 后再 dispatch 一次同名 CustomEvent（detail 一致，但避免无限循环：T5 只读 sessionStorage 并 remove，不会重 dispatch，所以 HomeView 监听 CustomEvent 只写 sessionStorage + switchSub，不转发 dispatch；T5 自己在 SettingsView 监听原事件 + onActivated 读 sessionStorage。按此实现无死循环）。
- 维护、更新、公告三个横幅放进 `<TransitionGroup>` 或各自 `<Transition>`，高度/透明度平滑展开收起（用 wrapper div transition 或 CSS grid-template-rows 0fr→1fr 简单过渡，避免 layout 突变）。
- WS handler 改造：
  - `new_clipboard`：保留 `syncLog`、`markRecentArrival`（已有到达行高光样式基础）、节流原生通知逻辑；把 `clip.refresh()` 替换为 `if (!clip.applyRealtimeMessage(data)) clip.loadClipboardItems({ silent: true })`；`autoCopyRemoteItem` 仍按原逻辑延迟执行（可在增量插入列表后立即执行不必等整页网络刷新）。
  - `clipboard_updated` / `clipboard_favorite` / `clipboard_deleted`：调用 `clip.applyRealtimeMessage(data)`，返回 false 才 `clip.loadClipboardItems({ silent: true })`。
  - `registered` 断线重连：`clip.syncDeletions().then(() => clip.loadClipboardItems({ silent: true }))`（不闪骨架）。
  - PIN 弹窗与公告弹窗改用 `MotionOverlay`，去除手写硬切换遮罩。清理 HomeView 未使用的 window 监听器（注意现有 `window.addEventListener('focus'...)` 等已有卸载保留）。

### 5. 统一快速粘贴（Spotlight 独立浮窗）
- 先检查 `src-tauri/src/lib.rs` 中 `toggle_quick_paste` 是否已是 `#[tauri::command]` 或私有 fn、command 注册列表（`invoke_handler!`）有哪些命令。若未暴露 command，新增 `#[tauri::command] fn toggle_quick_paste_window(app: tauri::AppHandle)` 调 `toggle_quick_paste(&app)` 并注册进 `invoke_handler!`（复用现有隐藏/显示保活逻辑，绝不销毁重建窗口）。
- `lib/tauri.ts` 新增 `toggleQuickPasteWindow()`：`invoke('toggle_quick_paste_window')`。
- `HomeView.vue`：
  - `toggleQuickPaste`（含 `__toggleQuickPaste`、子组件 `@toggle-quick-paste`、快捷键/空态触发通过子组件 emit 上来的路径）：若 `'__TAURI_INTERNALS__' in window`（或现有 tauri 环境判断 helper），调 `tauri.toggleQuickPasteWindow()`；不再打开主窗口里的遮罩 `showQuickPaste`（保留非 Tauri 浏览器 fallback `showQuickPaste = !showQuickPaste` 给 `QuickPastePanel`）。如果主窗口内原先 `showQuickPaste` 还承担“新建剪贴”输入框职能（读代码确认 QuickPastePanel 到底是历史粘贴还是新建输入！先核实），新建剪贴场景与快速粘贴历史分开处理：历史粘贴呼出独立 QP 窗；若原面板同时用于新建文本，提供独立轻量新建弹窗或保留新建入口走详情/编辑弹窗，不要丢失“新建剪贴”功能。务必读 QuickPastePanel 与 Rust 快捷键用途后写清楚方案。
- `QuickPastePanel.vue`（fallback/非 Tauri）：
  - 换成 Lucide 图标替换 `🖼 📄 📋` emoji；加 `<Transition>` 进出场；`qpSelectedIndex` watch 列表长度变化时 clamp 防越界；搜索支持服务端防抖请求 `api('GET', '/api/clipboard?search=...&limit=10')` 与本地即时过滤结合；打开时自动 focus 输入框（现在只写了 `autofocus` 和 ref 未 focus 的情况修掉）。
- `QuickPasteStandalone.vue`：
  - 合并 `onMounted`、`__qpActivate`、`focus`、`visibilitychange` 的重复刷新：设 300ms 内同次激活去重（`lastActivateRunAt` 间隔 <800ms 只执行一次），激活时先用已有列表立刻展示，再后台静默 `clip.loadClipboardItems({ silent: true })`（若 T3 类型已加；若并行编译未识别该 opts 字段可直接 `clip.refresh()` 但 `loading` 已有缓存时不显示骨架），失败只补一次延迟重试并清理 timer。
  - 展开/收起：`setSize` 前读取 `window.innerWidth/innerHeight`（或 `getCurrentWindow().innerSize()` 转 Logical）比较目标尺寸，若已一致跳过 setSize；内部内容高度用 CSS transition 过渡，首次 58px → 470px 时避免“先拉大透明窗口再等渲染”的空白闪（先让内部面板用固定高度渲染好，再 rAF 调整窗口尺寸，或顺序调整保证 <16ms 内完成，选实测逻辑更稳的）。
  - 搜索支持服务端防抖（输入 200ms 调 `/api/clipboard?search=...&limit=20`，本地已有数据先即时过滤），选中项高亮平滑（加唯一高亮指示背景 transition），顶部类型筛选切换平滑。空态/加载态轻量动画，禁止大位移或环境特效。

### 6. 新 vue-bits 组件 vendor 与同步状态 Dock
- 从本地 `D:\work\AI\component library\vue-bits\src\content\Micro\...` 或 `public/r/<Name>.json` 复制 `StatusMark`、`BlurText`、`HoldButton` 到 `src/desktop/src/components/fx/`，遵守：
  - 上游 `useReducedMotion` from `motion-v` 替换为项目 `./useReducedMotion`，系统 + 应用内开关双支持；文件头注释注明来源与改动点。
  - 若引入 `@hugeicons` 图标，保持原依赖（已安装）或换 lucide 均可；不改 `package.json`。
  - `HoldButton` 键盘可触发（空格/Enter 按下计时、松开取消），reduced-motion 时保留可理解的静态进度条和完成文字，不停在关键帧中间。
- 新建 `src/desktop/src/components/sync/SyncStatusDock.vue`：
  - 在 `HomeView` 底部左下角/侧栏旁放置紧凑胶囊（fixed 定位但不挡侧栏用户头像，或嵌在 `.main-content` 右下角悬浮小 pill，z-index 合理）。默认显示 `StatusMark` + 文案（在线同步 / 重连中 / 离线），点击展开卡片（带 Transition 进出场）。
  - 卡片展示：WS 状态（`useWebSocket` 暴露的连接状态字段，先读代码）、离线队列长度（`getQueueSize` from `utils/offlineQueue.ts`，提供“立即同步”按钮调 `flushQueue` 或重试，先查 offlineQueue 导出）、同步日志最近 5 条（读 `useSyncLog` 返回结构）、存储/缓存说明入口按钮（点击跳数据设置，用 SPEC §9.2 sessionStorage 契约跳 `{ section: 'data' }`）。
  - 不伪造上传百分比；只展示已有真实进度或队列状态。定期刷新队列数量用 10s interval + 窗口 focus，组件卸载清理 timer。

## 验证
- 为 `MotionOverlay`、`ConfirmDialog`、`SyncStatusDock`（mock 依赖）新增 Vitest 组件测试：open false 不渲染面板、切 true 渲染 role=dialog、Esc 触发关闭且退场后移除（vitest fake timers 或 Transition 测试 stub 处理）、version diff 纯计算 helper 输出正确（如抽纯函数到 `components/modals/versionDiff.ts` 新增文件并单测）。
- 若修改了 Rust `lib.rs`：仅做最小改动并运行 `cargo check --manifest-path src/desktop/src-tauri/Cargo.toml`（若全量 Rust 编译超过 5 分钟或本机缺依赖导致环境错误，记录真实错误并停止，不无限重试）。前端跑新增 vitest 与 `npx vue-tsc --noEmit`（自己文件 0 error）。
