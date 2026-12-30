# T6 — 桌面剪贴板内容流：去仪表盘化、一键复制、富卡片、OCR 命中、粘贴队列与品牌到达光

## 独占写文件
- `src/desktop/src/components/clipboard/**`（含 `ClipboardView.vue`、`ClipboardToolbar.vue`、`ClipboardTableRow.vue`、`ClipDetailDrawer.vue`、`ClipboardContextMenu.vue`、`ClipboardFilterPanel.vue`、`FavoriteStarCell.vue`、`FavoritesView.vue`、`TemplatesView.vue`、`favorites-view.css` 等）
- `src/desktop/src/composables/useClipboardActions.ts`、`useClipboardOperations.ts`、`useClipboardKeyboard.ts`
- 新建 `src/desktop/src/composables/useClipboardStack.ts`（粘贴队列）
- 新建纯工具与测试：
  - `src/desktop/src/utils/colorFormat.ts`
  - `src/desktop/src/utils/__tests__/colorFormat.test.ts`
  - `src/desktop/src/composables/__tests__/clipboardStack*.test.ts`
  - `src/desktop/src/components/clipboard/__tests__/*.test.ts`（只新增本票测试文件）
- `src/desktop/src/locales/zh.json` 与 `src/desktop/src/locales/en.json`（**全场只有你允许改这两个 locale 文件**；增键时两个文件键集合保持一致，保持合法 JSON 且不重排全文件，只追加到末尾 `}` 前）

严禁改：`HomeView.vue`、`App.vue`、`components/modals/**`、`components/ui/ModalDialog.vue`、`styles/**`、`composables/clipboardState.ts`、`clipboardLoad.ts`、`clipboardCache.ts`、`useClipboard.ts`、`api/**`、`types/index.ts`、`package.json`/lockfile。T3 正在给 `ClipItem` 增加 `ocrText/contentKind` 和给 `useClipboard()` 返回增加 `applyRealtimeMessage/isRevalidating`：你可以读这些字段（若并行期间 TS 暂时提示属性不存在，可用局部类型收窄 `item as ClipItem & { ocrText?: string }` 或 helper 兼容，不要改 T3 文件；最终集成时 T3 类型会合入）。

## 必做项

### 1. 工具栏与首屏去仪表盘化（`ClipboardToolbar.vue` + 相关局部样式）
- 去掉英文眉题 `Clipboard Stream` 或改为小而精致的中文/英文弱化标签（英文界面才显示对应英文），减少首屏顶部纵向消耗。
- 把默认常驻的 4 张统计大卡改为**默认一行“实时状态细带”**：左侧在线状态脉冲圆点（`StatusMark` 不跨票 import T4，直接用 CSS 小圆点 + pulse）+ “{n} 台设备在线” + “今日 {today} 条 · 本周 {week} 条 · 收藏 {favorites}” 精简文字，右侧放“统计详情”小按钮（点击平滑展开原来的 4 张统计卡，`<Transition>` 高度/opacity，展开状态存 sessionStorage `clipsync-stats-expanded` 默认收起）和现有的“总结今日动态/清理历史/上传文件/新建剪贴”动作（动作按钮不要全部挤在同一行导致窄屏溢出，允许主操作行与状态细带清晰分层）。
- 统计卡里的 `CountUp` 每次 totalItems 变都重挂载（`:key="stats.today"` 数字变才重挂，目前 key 是数值尚可）保留；样式改得更扁平精致（少边框阴影堆叠），用 CSS 明确过渡。
- 搜索框与视图分段（`FxRubberSegment` 保留）+ 类型筛选（`FxJellyRadio` 保留）在视觉上明确分行或分区，窄宽度允许横向滚动（`overflow-x: auto; scrollbar-width: none`）而非挤压重叠。顶栏已有全局 Ctrl+K，页内搜索 placeholder 强调“搜索剪贴内容…（支持图内文字）”（支持中英文 i18n 新键，加到 locale JSON）。
- 空态：保留 `DecryptedText` 但只在首次出现播一次（用 sessionStorage 或组件级标记避免切筛选来回重播太烦，或在筛选切换产生的空态直接静态标题），只保留一个主行动按钮（去掉工具栏和空态重复“新建剪贴”的重复强调，工具栏保留主按钮，空态 CTA 可改为“打开快速粘贴 / 新建剪贴”一个主动作）。

### 2. 一键复制、单击行为可配置与快捷键
- `ClipboardTableRow.vue` 右侧常驻一个**一键复制按钮**（lucide `Copy` / `Check`），位置在收藏/AI 之前，视觉清晰但不喧宾夺主；点击复制成功 1.2s 内切换为 `Check` + accent 色（项目 `isCopiedFlashing(item.id)` 已有现成响应式信号可直接用，或本地 ref + timer 清理）。受密码保护且未解锁时点击触发解锁而不是复制密文（复用现有 `copy` emit 流程，内部已有保护拦截）。
- “单击条目行为”：`localStorage.getItem('clipsync-row-click-mode')` 读取 `'detail' | 'copy'`（默认 `'detail'`），监听 `window` 的 `clipsync:row-click-mode` 事件更新；`'detail'` 时 `onRowClick` 保持打开抽屉（file 类型保留原预览行为或走详情抽屉按现状），`'copy'` 时非保护条目单击直接 `emit('copy', item)`。双击保留原行为（避免双击触发两次单击复制可加 200ms click 延迟或简单不延迟：若双击已打开预览，单击复制模式下双击也容易触发复制，用 220ms click timer 区分单击/双击，组件卸载清 timer）。
- `useClipboardKeyboard.ts`：检查现有 `j/k`、方向键、Enter、Space、F 收藏等键位，避免与输入框/PIN/弹窗冲突。补充：Space 在非输入框打开焦点条目预览/详情（若已被占用以现有契约为准，别破坏键盘测试）、Enter 复制（或按现有默认，在 QuickPaste/命令面板不劫持）。行快捷键提示在更多菜单或空态提示中清楚展示。

### 3. 行内菜单与右键菜单丝滑退场 + 滑动高亮
- `ClipboardTableRow.vue` 的 `.more-dropdown` 现在 `v-if="moreOpenId === item.id"` 直接消失：
  - 增加局部 `visibleMore` / `renderedMore` 状态或 CSS transition + Transition 组件包裹，实现打开 150ms origin-top-right scale(0.96)+opacity，关闭 120ms 退场后再卸载 DOM（例如父组件 `moreOpenId` 变空时本行记录 `leavingMore=true` 定时 120ms 清除，timer 在卸载时清理）。
  - 行下拉加键盘 Esc 关闭（全局 Esc 层不冲突）与点击外部关闭（检查现有 ctx/more 点击外部逻辑）。
- `ClipboardContextMenu.vue`：右键菜单加 `<Transition>` 或同等渲染延迟退场（进入 scale(0.96)+opacity 120ms、离开 opacity/scale 100ms，pointer-events 在关闭时立刻禁用防误点）；菜单位置防出屏（若现有已有保持）；菜单 hover 高亮背景加 transition。
- 收藏夹 popover（`FavoriteStarCell.vue` / `useFavoritePopover`）也加平滑进出场过渡，弹层内容不硬闪。

### 4. 富卡片、OCR 命中与品牌到达光
1. 纯工具 `utils/colorFormat.ts`：
   - `parseColor(input: string): { r: number; g: number; b: number } | null` 支持 `#RGB`、`#RRGGBB`、`rgb(r, g, b)`（0–255 clamp，不支持百分比可拒）、`hsl(h, s%, l%)` 转 RGB。
   - `formatColor(rgb, format: 'hex'|'rgb'|'hsl'): string`，`luminance` 计算返回应配黑字还是白字（WCAG 相对亮度 >0.45 用深色字）。
2. `ClipboardTableRow.vue` 富渲染（尽量拆小纯展示子组件到 `components/clipboard/rich/` 新目录避免行文件超 1000 行）：
   - 从 `item.contentKind` 或本地 fallback `detect`（可 import T3 新建 `utils/clipboardContent.ts` 中的 `detectContentKind`——但 T3 并行新建可能稍晚存在，安全做法是在本票写一个轻量 wrapper try 内联判断或直接在 `colorFormat.ts` / `rich/contentKind.ts` 写本地纯判断，不依赖 T3 新文件 import，避免编译暂缺）派生 `kind`。
   - **代码**：代码块预览用 `highlight.js` 按需语言（或直接 `hljs.highlightAuto` 带 5 个常用子集语言列表限制耗时，超长 >4000 字符先截断预览高亮），结果必须经 `DOMPurify.sanitize`（项目已装 dompurify）后再 `v-html` 或拆 token 文本渲染（优先 DOMPurify 白名单 `span, code`）；保留等宽 `--font-mono` 与横向滚动/两行截断。详情抽屉 `ClipDetailDrawer.vue` 也加代码高亮预览（若详情已有代码高亮检查是否复用）和“格式化 JSON”按钮（成功后预览更新，并提供“复制格式化结果”，不篡改原始剪贴板记录除非用户点保存/复制）。
   - **颜色**：渲染色票块（固定高 48–56px 或左侧色块+色值条），显示 HEX / RGB / HSL 三个分段小按钮，点击某个格式直接把该格式字符串写系统剪贴板（调 `emit('copy', ...)` 不适合改 item 内容——直接用项目 `tauri.setClipboardContent` 或 `navigator.clipboard` 工具函数并给 toast / 本地 copied 态，注意 Tauri 与浏览器降级，参考现有复制文本 helper）；点击色票主体也复制当前选中格式。切换格式 chips 平滑移动或颜色过渡。
   - **链接**：展示 Link2 图标 + 域名（`new URL` try/catch，非法退回文本）+ 路径次要色 + 右侧“在浏览器打开”小按钮（沿用现有 `useClipboardActions` 或详情里的安全打开外链方法，无现有则 `window.open(url, '_blank', 'noopener')` Tauri 环境用已装 `@tauri-apps/plugin-shell` open）+“二维码”小按钮：用已装 `qrcode` 的 `toDataURL(url, { margin: 1, width: 180 })` 生成二维码显示在小型 popover/详情卡内（带关闭按钮与“复制链接”），方便手机扫码。
   - **图片与 OCR**：缩略图固定尺寸容器（现有 72px 容器内 img 尺寸不稳定，给 `.clip-thumb` 和内部 img 明确固定高/宽或 aspect-ratio，加载完成 fadeIn 150ms）；当 `item.ocrText`（或类型断言兼容字段）非空时显示一行 `.ocr-snippet`（如 `图内文字：xxx`），并加“复制图中文字”小按钮。若当前搜索词 `clip.searchQuery.value` 非空且命中 OCR，自动展示命中的那一段（前后各 30 字上下文），搜索词用拆分数组 `{ text, match }` 渲染 `<mark>`（纯插值，绝不 v-html）。详情抽屉 `ClipDetailDrawer.vue` 也展示完整 `ocrText`（可折叠）和复制按钮。
   - 即将过期条目（`expiresAt` 在未来 24 小时内）显示小圆环倒计时或剩余时长徽标（语义 warning 色，不过度闪烁）。
3. **同步到达高光（品牌记忆点 2）**：`ClipboardTableRow.vue` 的 `row-enter`（`isRowEntering(item.id)`）已有滑入样式，补充 `.clip-item.row-enter::after` 一次性 `clip-arrival-sheen` 关键帧：左 -30% → 右 130% 宽 28% 的斜切低透明 accent 光束，600ms cubic-bezier(0.22,1,0.36,1)，`pointer-events: none`，动画结束后 opacity 为 0 且不写永久 `fill-mode: forwards`（关键帧终态 opacity 0，backwards 即可）；开启 reduce-motion 时直接不渲染该伪元素动画。确保 `.clip-item` `position: relative; overflow: hidden`（不裁掉下拉菜单！若 more-dropdown 在 overflow hidden 内会被裁，伪元素用独立层或只给行内一层 mask，不把 overflow hidden 加到含下拉弹出的父容器导致菜单被裁——下拉若 position fixed 或用 Teleport 则安全，否则光束限制在 `.clip-body` 背景渐变位置动画上更安全）。

### 5. 详情抽屉共享元素过渡与隐私/交互细节（`ClipDetailDrawer.vue`）
- 抽屉现有 `fx-drawer` Transition 保留退场，优化为面板 easeOut 240ms、关闭 180ms，遮罩同步淡入淡出。
- 图片预览过渡：点击图片或缩略图进入大图预览时，可用 `motion-v` 的 `motion.img`（已装依赖）做 scale/opacity layout 动画，或手写基于源缩略图 `getBoundingClientRect()` 的固定浮层 FLIP 克隆过渡（180ms 内，关闭还原）——若实现复杂可给大图容器加从缩略图位置 scale 过渡的轻量 FLIP helper（纯 DOM 函数，jsdom 无 rect 安全跳过），消除生硬放大。不要给同屏两个可见图片同时设置相同静态 `layoutId`。
- 抽屉内代码/文本正文应用 `--font-sans`（普通文本）与 `--font-mono`（代码）分离；敏感遮罩与密码保护遮罩加模糊渐变过渡。

### 6. 粘贴队列 Paste Stack（`useClipboardStack.ts` + 队列条 UI）
- 状态：enabled（自动收集开关）、items（最多 10 个 `{ id, text, type, sourceItem }`）、cursor（当前待粘贴索引 0..n-1）、collapsed。持久化到 `sessionStorage`（键按 userId scope 或登出清理，避免换号串内容；E2E/受密码保护且未解锁的条目不入队或入队时标记锁定需先解锁才能复制）。敏感内容不落 localStorage（优先 sessionStorage 或仅内存，推荐仅内存 + sessionStorage 非敏感预览，最安全是**仅内存队列**，刷新清空，符合剪贴板临时任务语义——采用仅内存队列并在 UI 说明“本次会话有效”）。
- 自动收集：在 `ClipboardView.vue` 内 watch `clip.items.value` 的前 5 条（仅在 `stack.enabled` 开启且初次基线建立之后），发现新的未收集 id（非 local- 临时重复、非受保护锁定条目）且 `timestamp` 在最近 5 分钟内，按时间先后 append 到队列尾部（去重内容连续相同，防循环）。
- 操作：`addItem(item)`、`removeAt(index)`、`moveCursor`、`copyNext({ advance = true })`（调用 `clip.copyItem(对应原始 item)`，成功后 cursor 前进，末尾循环回 0 并 toast/提示“已回到队首”）、`reset()`、`clear()`、`toggle()`。
- 快捷键：队列非空且开启时按 `Alt+P` 执行 `copyNext`（在输入框聚焦时不拦截或仍允许？剪贴板工具在列表界面按 Alt+P 比较安全，输入框内不拦截）。
- UI：`components/clipboard/ClipboardStackBar.vue`（新建，由 `ClipboardView.vue` 挂载）做成底部居中悬浮玻璃质感胶囊（位置避开 `FxGradualBlur` 与右下角 toast）：显示 `队列 i/n` + 当前条目文本摘要 + 按钮（上一项/复制并下一项/重置/收起/退出队列）+ 编辑小抽屉列出最多 10 项可删改序（先做删除/点击跳转即可）。工具栏加一个“粘贴队列”切换按钮（图标 `Layers`），开启/关闭/收集状态一目了然，全部有进出场 `<Transition>`。

## 验证
- 单测：
  1. `colorFormat` 各输入格式解析、格式化、非法值、对比度文字色。
  2. 粘贴队列 store/composable：去重、上限 10、前进与循环、删除当前项索引修正、reset/clear。
  3. 行组件（可选）：挂载 `ClipboardTableRow` mock props，断言存在一键复制按钮、点击 emit copy、切换 localStorage `clipsync-row-click-mode='copy'` 后单击行 emit copy。
  4. OCR `<mark>` 分片纯函数测试（防 XSS 不解析标签）。
- 更新 `zh.json` / `en.json` 添加本票新增的主要稳定 key（`row_copy_hint`、`color_hex` 等或 `ocr_in_image`、`stack_title` 等），保证 JSON 解析有效。运行本票新增 Vitest 与 `npx vue-tsc --noEmit`（确保你改的文件 0 error）。
