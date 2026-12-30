# ClipSync 现代化体验、动效与性能改造规格书

- 日期：2026-12-30
- 集成分支：`dev/cnb`（本仓库唯一的开发集成分支；本地与远端均无名为 `dev` 的分支，本文及交付验收所称“dev”均指 `dev/cnb`）
- 施工分支：`stepcode/feature/ux-modernization`
- 隔离 worktree：`.worktrees/ux-modernization`
- 状态：规格冻结，进入并行工单施工

## 1. 背景与核心判断

ClipSync 已具备跨设备实时同步、历史/搜索、收藏夹、模板、版本、OCR、AI Agent、工作流、分享、加密、订阅与多主题等能力。当前的主要问题不是“组件不够炫”，而是：

1. 数据刷新方式粗放：WebSocket 事件触发整页第一页刷新，导致已加载分页被收回、滚动跳动、批量勾选丢失。
2. 缓存层有正确性与性能缺陷：桌面 localStorage 每次读取全量 `JSON.parse`、伪 LRU、正文被截断至 5000 字、E2E 明文落 localStorage；移动端 `_scopedKey` 定义却未使用、磁盘缓存跨账号共享、下拉刷新命中旧缓存、写操作不清缓存、清理缓存不清磁盘。
3. 动效断层：桌面 177 个 Vue 文件仅少量使用 `<Transition>`，无 `<KeepAlive>`；弹层只有 CSS 入场无退场，子页切换直接销毁重建；移动端已有路由过渡但详情跳转绕过、底部 Tab 硬切，已有 `AppAnimations` 零引用。
4. 视觉层级偏仪表盘：首屏四张统计卡挤压内容；类型筛选和视图分段语义混杂；复制这一最高频动作藏在更多菜单；主题过多且部分 token（如 `--ease`）未全局共享；emoji 与两套图标库混用。
5. 缩略图链路重：桌面列表 72px 缩略图优先下载原图和完整条目密文，而服务端已有 600×600 缩略图。

设计目标：**70% 数据与状态切换不生硬 + 20% 排版材质克制 + 10% 品牌时刻的艺术点缀**。高级感来自丝滑物理节奏、清晰排版、材质层次和可信反馈，而不是满屏粒子与光标尾迹。

## 2. 已拍板默认决策（本轮直接执行）

1. **动效基调**：丝滑物理感为主，艺术光效只做三个记忆点；禁止全局鼠标尾迹、点击粒子、密集列表磁吸/3D 倾斜。
2. **桌面动画库**：统一采用 [vue-bits](https://vue-bits.dev/get-started/index)。严禁安装 npm 上的 `vue-bits` 同名包；一律 vendor 官方 registry 源码到 `src/desktop/src/components/fx/`（来源 `https://vue-bits.dev/r/<Name>.json` 或本地仓库 `D:\work\AI\component library\vue-bits\src\content`）。每个组件必须接项目自研 `fx/useReducedMotion.ts`（系统减少动画 ∪ 应用内减少动画开关），颜色使用 CSS token，卸载清理 rAF/timer/监听/WebGL 资源。
3. **主题策略**：收敛为 4 套精修皮肤 + 强调色选择器：`clearline`（澄明，默认）、`obsidian`（墨曜）、`paper`（纸间）、`mono`（原色）。旧 8 主题值做映射迁移并兼容存储读取；所有主题共享圆角、阴影层级、动效曲线 `--ease`、时长与 `--font-sans` / `--font-mono` token。为兼容现有 CSS 选择器，可保留 `theme-vercel/notion/linear` 等 class 作为上述 4 套皮肤的实现别名。
4. **单击行为**：默认单击条目打开详情（平滑迁移用户习惯），行内常驻“一键复制”主操作，双击/Enter/Space 快捷键明确；设置 → 外观提供“单击条目：打开详情 / 直接复制”选项（localStorage `clipsync-row-click-mode`，值 `'detail' | 'copy'`，默认 `'detail'`）。
5. **保留兼容性**：`SettingsDialog.vue` 仍被 `AiChatPanel.vue` 等引用，不直接删除；主设置统一走 `SettingsView.vue` 的分类面板模式（左选分类，右侧只显示该分类），旧入口通过事件跳回主设置对应分节。
6. **范围排除**：管理台（React + AntD）与官网静态站本轮不改 UI 技术栈，只保证后端契约向后兼容；桌面端不由 agent 启动 GUI，移动端仅在真机可用时由 agent adb 安装验证。

## 3. 体验地基修复（P0，必须全部落地）

### 3.1 桌面列表增量同步与渲染稳定性

- 禁止每次 WS `new_clipboard` / `clipboard_updated` / `clipboard_favorite` / `clipboard_deleted` 都调用第一页 `refresh()`。
- 新增实时增量入口：收到单条 `item` 或批量 `items` 时按当前筛选/归档视图判定是否应插入、更新或移出当前列表；未携带完整展示字段时才回退“静默合并第一页”（不得把已加载多页截断为 50 条，不得重置 `selected` 与滚动锚点）。
- 收藏/归档/置顶/删除默认乐观局部更新，失败回滚并给出错误提示；删除提供可撤销或明确反馈，不触发全列表骨架屏。
- 区分首屏加载（`loading`）和后台校验（`isRevalidating`）：SWR 命中时立即展示缓存，顶部只出现极细进度线或状态点，不出现骨架屏闪烁。
- 请求竞态：保留序列号防旧响应覆盖，同时用 `AbortController` 真正取消过期的列表/搜索请求；`api()` 对相同 GET key 支持在途单飞去重（调用方传 signal 时不合并不同生命周期请求）。
- 选中状态与行数据解耦或稳定保留：切换页码、WS 合并、局部更新不得清空用户勾选。

### 3.2 桌面内容缓存、缩略图与 IndexedDB

- 文本/全文缓存改为“内存 Map LRU（上限 300 条 / 约 8MB）+ IndexedDB 异步持久层 + localStorage 旧数据一次性迁移清理”。启动只异步水合一次，读取热路径 O(1) 内存访问，真 LRU 写回有节流。
- 正文不做 5000 字硬截断；详情缓存键关联内容版本（`updatedAt`/`version` 或内容 hash）防旧值。E2E 解密明文、密码保护/敏感未解锁条目**只进内存、不落任何持久存储**，登出/锁定立即清空。
- 新建通用 IndexedDB 轻封装（不新增重型依赖），按 userId 命名空间隔离；无 IndexedDB 环境（单测 jsdom）自动降级内存。存储剪贴板列表快照（首屏及最近查询 key）、设备列表、常用详情正文与图片缩略图 Blob；设置清理缓存时同步清理内存、IndexedDB 与 ObjectURL。
- 图片行内预览只请求缩略图 `/api/media/:id/preview`（支持尺寸参数时传小尺寸），绝不先下载 `/download` 原图或完整 `contentEncrypted`；原图只在详情预览或真正复制图片时按需拉取。
- 缩略图缓存：内存 ObjectURL LRU（约 80 个）+ IndexedDB Blob（按 id + 版本/ETag，上限约 150MB，LRU 淘汰）+ `IntersectionObserver` 可视区优先与上下 10 条闲时预取；`<img>` 使用固定尺寸防 CLS、`decoding="async"`、模糊占位到清晰的 CSS 过渡，替换 URL 时安全回收。

### 3.3 移动端缓存与同步修复

- `CacheService` 所有内存和磁盘读写、删除统一走 `_scopedKey(key)`；磁盘文件名使用 key 的 SHA-256（或安全编码哈希）避免 `#`、`&`、超长搜索词导致文件名错误；保留键长度与命名空间索引以便按用户清理。
- 磁盘容量检查不要每次全目录 `stat`：内存维护字节估算 + 文件修改索引，定时/超阈值再校准；淘汰按最后访问/修改时间。
- 设置页“清理缓存”必须同时清 `ClipboardProvider` 内存、`CacheService` 内存与磁盘、Flutter `imageCache` 以及 `cached_network_image` 磁盘缓存（可用 `DefaultCacheManager().emptyCache()`，需确认 `flutter_cache_manager` 可由现有依赖导入；若不可直接导入则通过 package_config 或显式清理其缓存目录，禁止失败静默）。
- `ClipboardProvider.refresh({bool forceRefresh = true})` 下拉刷新默认强制联网；普通进入/切 tab 走 SWR（先展示快照，后台拉新平滑合并）。任何本地写操作（收藏、删除、置顶、归档、标签、过期）和 WS 变更必须使相关列表缓存失效或同步更新缓存，杜绝 2 分钟内读到旧收藏状态。
- `_fetchPage` 增加请求 generation 计数，快速搜索/筛选时旧响应不得覆盖新筛选；`_isLoading` 用计数或 token 管理，避免并发请求互相提前复位 loading。
- 图片 token 不要在每张卡片异步读取后二次 setState 闪烁：使用 `TokenStore` 已提供的同步/缓存能力（若没有则新增进程内缓存并在 token 写入/清除时同步），缩略图保持 `CachedNetworkImage` + 稳定 headers + `memCacheWidth`。
- 设备列表不做无意义分页；移除滚动到底反复 `loadDevices(forceRefresh: true)` 的逻辑（用户手动下拉或设备在线状态变化才刷新）。

## 4. 后端性能、同步与媒体契约（保持旧客户端兼容）

1. **数据库索引与搜索**（新增迁移 `094_*.sql`，遵守现有迁移编号/管理器约定）：
   - 建立匹配 `(user_id, archived, pinned 表达式, created_at DESC)` 的复合部分索引，覆盖主列表排序，消除 filesort。
   - 启用 `pg_trgm`（失败需容错不阻断整批迁移），为 `content_preview`、`ocr_text` 建 GIN trigram 索引，改善 `%keyword%` 模糊搜索。
   - 列表查询避免不必要的全量 `COUNT(*)`：保留现有 `page/limit` 响应字段与 `pagination.total` 兼容；支持可选 `cursor` 游标模式（返回 `pagination.nextCursor`），或游标缺省时行为完全不变。
   - 支持增量同步参数/端点（如 `GET /api/clipboard/changes?since=...&limit=...`）：基于 `updated_at` 与删除墓碑返回变更 items 和 `deletedIds`、`serverTime`/`cursor`，鉴权与 userId 隔离严格一致。
2. **Redis 策略**：
   - 不缓存用户私有剪贴板正文列表；Redis 记录用户剪贴板版本号（`INCR` 或 `GET` 读版本），响应头/元信息提供同步游标，Redis 不可用时优雅降级为 DB 时间游标。
   - 对读多写少的设备列表、模板/收藏夹树或统计快照做带 TTL 的 Redis 缓存（内存降级），在对应写路由主动失效；严禁跨 userId 串缓存。若某路由写入口分散且无法全覆盖失效，宁可只对设备列表做事件驱动短缓存也不引入脏数据。
3. **媒体端点**：
   - `/api/media/:id/preview` 支持可选 `?w=64|128|256|600`（clamp 合法范围，默认保持 600 行为），优先生成/复用缓存缩略图（sharp WebP/JPEG），不要每次请求重新 sharp resize。
   - 私有图片响应改 `Cache-Control: private, max-age=31536000, immutable`（预览内容按 hash/文件名不可变）并提供 `ETag` 与 `304` 支持；保持现有鉴权与 CSRF 机制可用（Bearer 场景不破坏现有客户端）。
4. **统计接口**：`/api/clipboard/stats`（若存在）确保走索引单次条件聚合而非多次串行 count（如现状已高效则不改）。

## 5. 桌面视觉与交互规格

### 5.1 「澄明流白 · Clearline Atelier」

- 剪贴板首页去仪表盘化：默认不展示四张占高白卡，改为紧凑“实时状态细带”（如在线状态脉冲点 + 在线设备数 + 今日新增 + 本周/收藏摘要 + “查看统计”展开按钮），点击可展开原统计卡（使用平滑高度/透明度过渡）。统计详情不删除，只从默认常驻改为可展开。
- 视图切换（时间流/仅收藏/归档）与类型筛选（全部/文字/图片/链接/文件）在视觉上明确分层：保留已接入的 `FxRubberSegment` 和 `FxJellyRadio`（vue-bits），排布和间距更克制，窄宽度允许横滑而不是挤爆。
- 行内常驻一键复制按钮（图标按钮 + tooltip），单击默认打开详情（设置可改单击复制）；受保护未解锁条目始终不可直接复制明文。
- 行内“更多”下拉、右键菜单、收藏 popover 加 origin 缩放 + 淡入淡出退场；菜单内 hover 高亮块平滑移动（参考 vue-bits `GlideSelect` 手感，可轻量自实现 CSS 变量或单高亮层，不强引 hugeicons）。
- 行内 emoji 图标（尤其 QuickPaste）替换为 Lucide 矢量图标；业务 UI 统一 Lucide，vendor 进来的 vue-bits 组件允许保留少量 hugeicons 内部图标（已装），不在业务代码再新增 emoji 图标。
- 字体拆分：`--font-sans` 用于界面与正文，`--font-mono` 用于代码、链接域名、计数、时间、快捷键；去掉正文默认等宽造成的生硬感。

### 5.2 四套精修主题与旧主题迁移

- `ThemeStyle` 对外支持 `'clearline' | 'obsidian' | 'paper' | 'mono'`；读取 localStorage 旧值映射：`vercel → mono`、`linear/raycast → obsidian`、`notion → paper`、`apple/arc/clipsync → clearline`（用户主动选择过的映射后正常持久化，不反复强制覆盖）。
- 4 套主题分别映射到现有 CSS class（`clearline` → `theme-clearline`，`obsidian` → `theme-raycast` 或 `theme-linear`，`paper` → `theme-notion`，`mono` → `theme-vercel`），并在这些 class 上定制精修色板；补全全局公共 token：`--ease: cubic-bezier(0.22, 1, 0.36, 1)`、`--ease-d: 180ms`、`--font-sans`、`--font-mono`、`--z-*`。
- 新增强调色选择器（如品牌蓝、紫罗兰、翡翠绿、琥珀、单色），通过 CSS 变量 `--accent-user` 或覆盖 `--accent` 派生 `--accent-light/--accent-hover`（保证 `--accent-fg`/`--text-inverse` 对比度可读），持久化 localStorage。
- 修复主题预览卡片文字/背景错配：主题缩略图使用内联 style 直接传入该主题真实 `bg/surface/accent/text` 四色，不再靠默认分支猜颜色。

### 5.3 设置、安全与布局

- `SettingsView.vue` 改为左侧分类单选、右侧仅渲染当前分类面板（切换过渡 180ms），不再左侧点击“通用”但右侧连续堆叠全部组。`useSettingsSearch` 搜索结果点击后切换到目标分类，滚动并短暂高亮具体设置项。设置子页（themes/security/sessions 等）在当前面板内平滑替换并可返回。
- 服务器地址从通用首屏移到“高级连接”折叠区，修改后需点击保存/确认并提示重连影响（保留原有保存逻辑）。
- 弹窗版 `ModalManager` 的本地假 `twoFA` 开关移除，改为说明 + “前往安全设置”按钮，触发统一事件跳转主设置的真实安全分节（见契约）。E2EE 假开关不得恢复。
- `SettingsDialog.vue` 保留导出/Props 兼容现有引用，可在其内部提示或点击跳转主设置；不破坏 `AiChatPanel.vue` 编译。
- `AppSidebar`、`TitleBar`、`CommandPalette`：
  - 侧栏折叠时文字淡入淡出与宽度 240ms 过渡协调，选中态仅保留一个指示器；顶部品牌、面包屑、未读徽标使用平滑数字/透明度变化。
  - 标题栏增加“隐私面纱”按钮（眼睛图标，激活态高亮，tooltip 快捷键 `Ctrl+Alt+H`），由 `usePrivacyVeil.ts` 自包含管理根 class 与全局快捷键，登出或关闭应用不持久化开启状态。
  - `CommandPalette` 加退场过渡（淡入 + scale 0.98→1 + blur 收敛），键盘选中项使用平滑滑块指示（如已有自绘高亮则加 transition 且唯一）。

## 6. 桌面动效与弹层规格

1. **统一 MotionOverlay / ModalDialog**：用 Vue `<Transition>` 或 `motion-v` 实现“遮罩 opacity 退场 + 面板 translateY(8px)/scale(0.98) + opacity 退场”，时长 enter 200–240ms、leave 150–180ms，`Teleport to="body"`。打开时焦点进入、关闭后归还触发元素；保留 Esc 与 Tab focus trap；`useReducedMotion` 命中时去位移/blur，仅保留极短或瞬时透明度切换。
2. **ModalManager**：
   - `HomeView` 首次打开后再挂载 `ModalManager`（可用 `modalManagerEverOpened` 锁存 true），关闭时不再 `v-if` 卸载整个管理器，从而让内部 ModalDialog 的退场动画能完整播完。
   - 内部重型子弹窗组件改 `defineAsyncComponent` 并按 `showModalType` 懒挂载对应类型；避免打开一个弹窗时实例化全部十余个子组件。若某子弹窗自身只接收 `showModalType` 并内部渲染 ModalDialog，保留其挂载但确保其内容不提前请求重资源（必要时按需加载）。
   - PIN 弹窗、公告列表弹窗、内联 AI 卡、批量操作条等改用 `MotionOverlay` 或 `<Transition>`，具备退场动画。
3. **HomeView 子页切换**：`<KeepAlive :max="6">` 包裹动态子页（注意 `v-if/v-else-if` 链重构为单一动态组件或显式 key 缓存组件，确保 6 个子页能保活且切换时 props/emit 不丢），外层 `<Transition name="page-fade" mode="out-in">`（约 180ms 淡入 + 6px 位移）。`ClipboardView` 在 default/archive 切换时复用逻辑保持一致（可 key 按实际子页或统一 clipboard 实例；统一实例通过 mode prop 切换时已有逻辑兼容，但归档来回不要重复请求）。
4. **统一快速粘贴（QP）**：
   - 桌面 Tauri 环境优先走 Rust 独立 QP 窗（已有 `toggle_quick_paste` Rust 内部函数；若无 command 包装则暴露/复用已有 command，勿重复创建窗口）。`HomeView` 内不再同时打开另一套遮罩 QP；非 Tauri 浏览器环境才 fallback 到本地 `QuickPastePanel`（同步清理其 emoji 图标与仅本地 10 条局限）。
   - `QuickPasteStandalone.vue`：保留已常驻隐藏窗口复用；`onMounted`、`__qpActivate`、focus、visibilitychange 多次触发刷新需合并去抖（单次激活最多一次有效刷新，失败退避只一次，且静默不闪骨架）。窗口尺寸不要每次 `setSize` 跳变：先比较当前 inner size 已是目标尺寸则跳过 setSize；展开/收起用内部固定外框 + CSS `height`/opacity 过渡 180ms（在 Rust 侧首次激活后再调整窗口高度且不闪烁，或固定展开高度容器内裁切过渡，实测不抖动为准）。
   - QP 搜索支持服务端防抖搜索（直接调用 `api('GET', '/api/clipboard?search=...&limit=10')`），同时先用本地已缓存条目即时过滤，远端返回后合并；选中索引随结果集收敛；复制后立即关闭隐藏。
5. **新增 vue-bits 组件（本批 vendor 并改造）**：
   - `StatusMark`：20px 状态符，空闲虚线环 → 同步中旋转弧 → 完成打勾，接 reduced-motion（静止勾/静态状态色）。
   - `BlurText`：低强度 blur + opacity 显影，只用于登录副标题/特定品牌短句，不对长 AI 消息逐段频闪。
   - `HoldButton`：长按液面填充确认（松开提前取消回弹），接 reduced-motion 时提供点击后二段确认或直接确认降级（保留无障碍键盘触发）。
   - `PulseHeart`：收藏星标一次性脉冲（接项目星标 `FavoriteStarCell` 或 T5 提供通用按钮封装，跨票契约见 §9）。
   - `SquishSwitch`：阻尼拉伸开关，用于设置主开关或外观示例（不影响已有 Switch 逻辑）。
   - `RefineFrame`：固定宽高比媒体容器，queued/loading → ready 的 blur/saturate 过渡（若未接入行内，也可用于图片详情/预览占位）。
   - `Aurora`：官方 vue-bits Aurora（`ogl`），vendor 进 `fx/Aurora.vue`，只由 `AuthPage.vue` 异步组件懒加载；封装 reduced-motion 静态渐变、不可见时暂停、卸载销毁 WebGL context。
6. **同步状态 Dock（`components/sync/SyncStatusDock.vue`）**：常驻侧栏底部或左下角的小型状态胶囊（不遮挡列表），点击向上弹出精致浮层：显示 WS 在线/重连/离线状态、离线队列待同步条数（可触发重试）、正在上传文件与真实进度（订阅现有上传事件/自定义事件；若无上传进度源则显示上传中状态并注明真实来源，不伪造百分比）、最近几条同步流水摘要（来自 `useSyncLog`）。状态图标使用 `StatusMark`。在 `HomeView` 挂载。

## 7. 三个品牌记忆点与隐私面纱

1. **登录与品牌**：登录页右侧沉闷黑蓝块升级——铺低饱和品牌色 `Aurora` 流光（懒加载、低亮度不抢表单），上方保留清晰玻璃/墨色卡片承载品牌宣言“跨设备同步剪贴板的最佳方式”与简洁流动示意；品牌标题或副标语用一次性低强度 `BlurText` 显影。`Waves` 可在浅色背景或局部保留，不与 Aurora 过度叠色。
2. **同步到达光**：远端新条目行入场时，一次性 600–800ms 的细窄高光从行左滑到右并消散（CSS 伪元素 transform 动画，`animation-fill-mode` 结束后自动回到透明基线，不写 `forwards`），同时复用现有滑入/焦点环。只对新到达 id 播一次，普通刷新不重播。
3. **卡片 → 详情共享元素感**：图片缩略图打开详情抽屉/大图时使用 `motion-v` `layout`/`layoutId`（或安全的手动 FLIP 封装）实现平滑形变；若同屏双元素导致 layoutId 冲突，改用基于源 `getBoundingClientRect()` 到目标位置的 FLIP 过渡（200ms 内），抽屉关闭同步回缩。无 DOM 环境安全降级。
4. **隐私面纱**：`html.privacy-veil` 时，列表 `.clip-text`、`.clip-thumb img`、代码内容、OCR 片段等文本/图像加 `filter: blur(8px)`（transition filter 180ms），保留卡片布局、类型色块与元信息；切换开关可带极轻提示。快捷键 `Ctrl+Alt+H`（避开系统常用冲突，冲突时可在设置改）。

## 8. 富卡片、效率功能与版本 Diff

### 8.1 富内容类型（不改后端 content_type 枚举，桌面加 `contentKind` 派生）

- `ClipItem` 新增可选字段：`ocrText?: string`、`contentKind?: 'text' | 'code' | 'color' | 'link' | 'image' | 'file'`、`contentVersion?: string`（如 `updatedAt`）。
- 分类规则：显式 file/image 优先；纯链接为 link；识别 `#RRGGBB`/`#RGB`/`rgb(...)`/`hsl(...)` 为 `color`；通过既有 `detectContentType` 判断 code 为 `code`；其余 text。保留原 `type` 字段兼容。
- **代码卡**：卡片/详情用已安装 `highlight.js`（按需语言或 common）只读高亮，纯文本 fallback 绝不抛异常；提供“格式化 JSON”（解析成功美化为 2 空格缩进，失败提示非合法 JSON）与复制格式化结果。
- **颜色卡**：大号色票块 + 颜色名/原始值 + HEX / RGB / HSL 格式切换 chips（不用 emoji），点击格式值直接写剪贴板并给反馈；转换函数纯函数可单测。
- **链接卡**：展示 favicon 占位/Link 图标、域名加粗、路径与 query 次级弱化；一键浏览器打开（沿用现有外链安全封装）、一键生成二维码弹层/内联卡片（`qrcode` 已装），方便手机扫码打开。
- **OCR 浮现**：映射后端返回的 `ocrText`；图片条目卡片在有 OCR 时显示一行可折叠/截断的“图内文字”摘要；搜索词命中 OCR 而非正文时自动展示命中片段并 `<mark>` 高亮（纯文本分片渲染，严禁 `v-html` 注入 XSS）。行内/详情提供“复制图中文字”。
- **版本 Diff**：在 `VersionHistoryModal.vue` 用已装 `jsdiff`（`diffLines` / `diffWordsWithSpace`）实现版本选择对比（默认选中当前与上一版）+ 双栏/行内切换（窄宽自动行内）+ 新增柔和绿底、删除柔和红底删除线；恢复前可预览对比结果。恢复失败有提示，恢复成功刷新条目详情缓存。

### 8.2 粘贴队列（Paste Stack）与定向推送

- **粘贴队列**（桌面纯前端会话功能）：`useClipboardStack.ts` 管理最多 10 条队列（按 userScope 存 sessionStorage 或 localStorage），支持：
  - 开启“自动收集最近复制”时 watch 剪贴板列表顶部新条目（只在开启期间收集，且排除已存在重复 id），或从当前行/选中条目一键加入队列。
  - 队列浮动控制条（位于列表底部或同步 Dock 旁，可收起）：展示当前下一条摘要、序号 `i/n`、跳过/复制并前进/重置/清空/移除单项。
  - 快捷键：队列激活时 `Alt+P` 复制当前队列项并前进（避免与全局 `Ctrl+Shift+V` 冲突），Enter 或点击按钮也可推进。写入剪贴板走 `clip.copyItem`（继承去重与图片处理），不自动关闭主窗口除非用户点“复制并隐藏”。
- **发送到指定设备（若后端支持定向 WS 则实现，否则走明确标注的可行路径）**：先检查 `src/server/src/ws/server.js` 是否支持 `targetDeviceId`/`deviceId` 定向发送与客户端接收命令。若 T1 新增了安全定向推送接口（如 `POST /api/clipboard/:id/send` body `{ targetDeviceId }`），桌面行菜单加“发送到设备…”（列出在线设备）→ 调用接口；接收端收到定向事件时 toast/原生通知“来自某设备的剪贴内容”并可直接写入剪贴板（默认遵循用户自动写入设置，定向推送建议仅弹确认不静默覆盖，更安全）。若后端定向链路改动风险高，可降级为“生成临时分享链接/二维码发给设备”并在 UI 文案中如实说明，禁止假发送成功。

## 9. 跨工单接口契约（冻结，禁止私自改名）

### 9.1 T3 提供，T4/T6 消费（在 `useClipboard.ts` 返回值中暴露）

- `applyRealtimeMessage(data: any): boolean`：增量处理 WS 消息并更新 `items`/`totalItems`/`mainTotalItems`；返回 `true` 表示已处理（无需外部再 refresh），返回 `false` 表示需要调用方兜底 `clip.refresh()`。
- `isRevalidating: Ref<boolean>`：SWR 后台校验进行中（`loading` 仅用于首屏/主动整页加载）。
- `loadClipboardItems(opts?: { page?: number; append?: boolean; all?: boolean; favorite?: boolean; view?: 'all'|'archive'; limit?: number; silent?: boolean })`：保持原参数向后兼容。
- `ClipItem` 新字段（`clipboardState.ts` 定义，`useClipboard.ts` re-export 类型自动带上）：`ocrText?: string`、`contentKind?: 'text'|'code'|'color'|'link'|'image'|'file'`、`contentVersion?: string`。
- T3 不改 `components/**`，T4/T6 不修改 `useClipboard.ts`、`clipboardLoad.ts`、`clipboardState.ts`、`clipboardCache.ts`。若 T4/T6 发现缺 helper，写在自己独占文件内组合调用现有公开方法。

### 9.2 T4 提供，其它票可消费的事件契约

- 跳主设置指定分节/子页：
  - 调用方写 `sessionStorage.setItem('clipsync-pending-settings-section', JSON.stringify({ section: 'privacy' | 'data' | 'general' | 'security' | 'shortcuts' | 'appearance' | string, subPage?: string }))`；
  - 同时 dispatch `window.dispatchEvent(new CustomEvent('clipsync:open-settings-section', { detail: payload }))`；
  - T4 在 `HomeView` 监听该事件：执行 `switchSub('settings')`，已存在 payload 留在 sessionStorage 供 `SettingsView` 消费；T5 在 `SettingsView` 的 `onMounted` 和事件监听里读取并 remove 该 sessionStorage key，切换到对应 section（若有 `subPage` 且注册表中存在则打开对应子页，否则 `section === 'security'` 映射到 privacy 分节下安全子页或 security 子页）。
  - T4 在 `ModalManager` 移除假 `twoFA` 开关，按钮点击先写上述 sessionStorage（`{ section: 'privacy', subPage: 'security' }`）并 dispatch 事件，再 `emit('close-modal')`（或发出一个新 emit 由 HomeView 接收，优先用 window CustomEvent 解耦）。

### 9.3 T5 提供，其它票消费

- `usePrivacyVeil.ts`：自包含根 class `html.privacy-veil` 与 `Ctrl+Alt+H` 快捷键（用可重绑定模块单例防重复监听，在 `TitleBar` setup 调用即可全局生效）。T6 行内元素只需保留 `.clip-text`、`.clip-thumb img`、新增 `.ocr-snippet`、`.code-content` 类名，T5 在 `globals.css` 统一加 blur 规则。
- 设置项单击行为：T5 在 `AppearanceSettings.vue` 写 localStorage `clipsync-row-click-mode`（`'detail'|'copy'`），并 dispatch `window.dispatchEvent(new CustomEvent('clipsync:row-click-mode', { detail: mode }))`；T6 在 `ClipboardTableRow.vue`（或 `ClipboardView.vue`）监听并应用。
- T5 提供 `fx/PulseHeart.vue`（props 至少支持 `active?: boolean`、`size?: number`，emit `change` 或 click 透传——T6 不跨票 import 它，避免并行编译暂缺；由主会话集成时可选用）。同理 T6 不跨票 import `HoldButton`、`RefineFrame`，各票内部依赖自己已有或本票新建文件。

### 9.4 T1 提供，T3/T4/T2 可选消费（全部向后兼容）

- `GET /api/clipboard` 响应条目继续含 `ocrText`、新增可选 `updatedAt`；`pagination` 可新增 `nextCursor?: string | null`（旧客户端忽略）。
- 增量端点 `GET /api/clipboard/changes?since=<ISO>&limit=100` → `{ items: [...同列表 item 结构], deletedIds: string[], serverTime: string, hasMore: boolean }`（T3 客户端若消费需先校验字段并保留 fallback 到 `syncDeletions` + 首页合并）。
- `GET /api/media/:id/preview?w=128` 返回图片流，`ETag` 与 `Cache-Control: private, ...`；不支持 `w` 的旧客户端继续拿默认 600px。

