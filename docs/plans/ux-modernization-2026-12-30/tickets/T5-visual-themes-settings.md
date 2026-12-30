# T5 — 桌面视觉体系、4 主题 + 强调色、设置信息架构、导航与登录 Aurora

## 独占写文件
- `src/desktop/src/styles/globals.css`
- `src/desktop/src/styles/prototype-v2.css`（不要动 `modal-shared.css`，归 T4）
- `src/desktop/src/composables/useTheme.ts`
- `src/desktop/src/types/index.ts`（**只准修改 `ThemeStyle` 等主题相关类型行**，文件其余内容原样保留）
- `src/desktop/src/components/settings/**`（含 `SettingsView.vue`、`useSettingsSearch.ts`、各分组与子页；`SettingsDialog.vue` 可改但需保持现有导出/Props 兼容）
- `src/desktop/src/components/layout/AppSidebar.vue`、`TitleBar.vue`、`CommandPalette.vue`
- `src/desktop/src/components/auth/**`（`AuthPage.vue` 等）
- `src/desktop/src/components/fx/README.md`（追加/更新本批全部新 fx 组件清单——含 T4 的 StatusMark/BlurText/HoldButton，readme 描述可写“本批接入”不必去读 T4 文件）
- `src/desktop/src/components/fx/FxPageHeader.vue`
- 新建 `src/desktop/src/composables/usePrivacyVeil.ts`
- 新建本票指定 fx 组件：`src/desktop/src/components/fx/PulseHeart.vue`、`SquishSwitch.vue`、`RefineFrame.vue`、`Aurora.vue`（以及 Aurora 需要的私有子文件可放同目录前缀 `aurora-*.ts`，不改其它 fx 文件）
- 测试：只新增 `src/desktop/src/components/settings/__tests__/uxThemeOrSettings*.test.ts`、`src/desktop/src/composables/__tests__/uxTheme*.test.ts`、`src/desktop/src/composables/__tests__/privacyVeil*.test.ts`。

严禁改：`HomeView.vue`、`App.vue`、`ModalManager.vue`（归 T4）、`components/clipboard/**`、`api/**`、`composables/useClipboard.ts`、`locales/*.json`、`package.json`/lockfile（`ogl` 主会话已安装好）。

## 必做项

### 1. 四套精修主题 + 强调色 + token 治理
- 类型与存储：
  - 扩展 `ThemeStyle` 为 `'clearline' | 'obsidian' | 'paper' | 'mono'`（或同时保留旧联合成员以兼容外部显式类型，但 `allThemes` 只返回这 4 个新风格：`{ value: 'clearline', label: '澄明 Clearline', ... }`、`obsidian 墨曜`、`paper 纸间`、`mono 原色`）。
  - `useTheme.ts` 初始化时读取 localStorage `clipsync-theme-style`，映射旧值：`vercel→mono`、`linear/raycast→obsidian`、`notion→paper`、`apple/arc/clipsync→clearline`；无存储或非法值默认 `clearline`。保留 `clipsync-theme-migrated-clearline` 逻辑时不要每次都把用户已选的 4 主题重置掉。
  - `applyTheme()` 根 class：`clearline → theme-clearline`，`obsidian → theme-raycast`（在其 CSS block 上精修成墨曜色调）或 `theme-linear`（任选其一并在 CSS 完整定义亮暗两套），`paper → theme-notion`，`mono → theme-vercel`。移除旧主题 class 列表包含所有 8 个 class，避免残留。继续添加 `light`/`dark` class 并同步 Tauri 标题栏。
  - 新增强调色：`accentColor` ref，持久化 `clipsync-accent-color`，选项如 `default`（跟随皮肤）、`blue`、`violet`、`emerald`、`amber`、`graphite`。应用时在 `document.documentElement` 上设置 `--accent`（或在主题块允许时通过 inline style 覆盖）以及用 `color-mix` 设置 `--accent-hover`、`--accent-light`、`--accent-bg`（inline CSS 支持 color-mix 的字符串值直接赋给 style.setProperty 可行）。检查暗色主题文字对比度（accent 按钮文字使用现有 `--text-inverse` 或设 `--accent-fg` 保证可读，不要出现白字写浅底）。
- 在 `globals.css` 非 scoped `:root` 公共层补齐所有主题共享 token（不要只放在 `.theme-clearline` 里）：`--ease: cubic-bezier(0.22, 1, 0.36, 1)`、`--ease-d: 180ms`、`--font-sans`、`--font-mono`、`--font-content`（指向 `--font-mono`，兼容旧代码），`html` 或 `body` 主字体改用 `var(--font-sans)`。全局 `:focus-visible` 焦点环统一精致柔和（2px accent/外发光 ring，输入框已有自定义的可协调）。
- 4 套主题视觉精修（改对应 CSS class 块的色板/阴影，不要大改 DOM）：
  - `clearline`：清透冷白 `#F7F8FA` 底、纯白 surface、低饱和品牌蓝 accent（默认接近现有 `#3A6BE0` 但稍微深邃精致）、细 1px 半透边框、极浅多层中性阴影（去掉大面积紫投影）；暗色用深石墨蓝黑。
  - `obsidian`（映射 theme-raycast 或 theme-linear）：近黑 `#0B0C0F` base、四级表面 `#121418 / #171A20 / #1F232B`、1px `#ffffff12` 描边、冷白高亮或冰蓝 accent，暗色也要有精致对比（若选 theme-linear 注意它的 light 模式，确保 obsidian 在 light 下映射到合理浅色或 obsidian 固定提供亮暗且 mode 切换正常——用户选浅色模式时 obsidian 也应有合理浅石墨观感）。
  - `paper`（theme-notion）：暖纸白 `#F6F4EF`、卡片 `#FDFCF9`、墨色 `#262523`、墨绿/赭石 accent，纸张微噪点可用极轻 CSS radial/texture（不加外链图片）。
  - `mono`（theme-vercel）：纯净黑白灰，零多余彩色（语义状态色除外），按钮黑白反转锐利干净。
- 检查 `FxSpotlightCard.vue` 等注释提到 `--ease` 只在 clearline 定义的问题随之根治。所有主题 `transition` 不写无属性限制的 `all`（你新写/改的 CSS 规则改成明确 `background-color, color, border-color, transform, box-shadow` 列表；存量不强制全量重写）。
- 主题预览错配若在 `ModalManager` 已由 T4 修，你在 `settings/settings-dialog/ThemeSubPage.vue` 与 `AppearanceSettings.vue` 里也改成用每个主题的 4 色数组 `{ bg, surface, accent, text }` 生成预览，不再用白色文字配浅色渐变。外观页加入 4 主题卡片预览 + 强调色圆点选择器 + 单击条目行为设置（localStorage `clipsync-row-click-mode` 默认 `'detail'`，切换时写存储并 dispatch `window.dispatchEvent(new CustomEvent('clipsync:row-click-mode', { detail: mode }))`）+ 减少动画开关（现有逻辑保留）。

### 2. 设置信息架构重做
- `SettingsView.vue`：目前左侧锚点 + 右侧所有 section 堆叠滚动。改为：
  - 左侧分类按钮点击只切换 `activeSection`（从 route query/hash 或 sessionStorage 可选同步，不必改全局 router 文件），右侧只渲染当前选中分类对应的面板组件（用 `<Transition name="settings-panel" mode="out-in">` 包裹 `<KeepAlive>` 或动态 component，200ms fade + 4px 位移）。
  - 若现有代码依赖“锚点 id 滚动定位”或子页跳转，仔细读 `scrollToSection`、`activeSubPage`、`subPageRegistry`、`useSettingsSearch.ts` 后重构：搜索点击结果 → 先设置 `activeSection` 到目标分组 → nextTick 后如果定位到具体控件用 `data-setting-key` 或文本高亮加一次 1.2s 柔和 ring 高亮类。保留原有设置搜索与“审查设置”AI 内联卡（卡片展开加 `<Transition>`）。
  - 安全设置入口 `subPage: 'security'`：支持跳转到真实安全子页（`SecuritySubPage.vue`）或 Privacy 面板下的真实安全区域，绝不指向只含本地假开关的 ModalManager。
  - 消费 SPEC §9.2 契约：在 `SettingsView` `onMounted` 和 `onActivated`（从 `@vue/runtime-core`/`vue` 导入）检查 `sessionStorage.getItem('clipsync-pending-settings-section')`，存在则解析校验合法 section，立即 remove，切换 activeSection/子页。同时添加 `window.addEventListener('clipsync:open-settings-section', handler)` 监听同名事件（handler 同样只读 sessionStorage，不重新 dispatch），卸载时移除监听。这样 T4 的 HomeView 无论 SettingsView 是否已挂载/激活都能触发它更新。
- 服务器地址移到 `GeneralSettings.vue` 的“高级连接”折叠块（用平滑展开过渡），保存按钮逻辑保留，并加一行小字提示“修改后将影响数据同步连接，保存后自动重连”。`GeneralSettings` 里同步间隔/历史上限描述与真实行为对齐（实时 = 原生事件监听，0 轮询）。
- `SettingsDialog.vue`：保留原 export、props 与打开接口（因为 `AiChatPanel.vue` 等引用），若其内部仍是旧堆叠弹窗，可以在打开时改为 emit close + dispatch SPEC §9.2 跳主设置对应 section（将调用方传入的初始 tab/section prop 映射到主设置 key），或者保留内容但复用新的分类面板组件；选择不破坏外部调用编译且视觉不割裂的方案，并在报告中说明。
- 清理硬编码中文：你新增的界面文案用 `t(key, '中文')` 或 `tf(key, '中文')`（不要编辑 zh.json/en.json）。其中英文环境下若 `t` 找不到 key 会回退中文，因此对新加的关键固定标签优先在代码内根据 `currentLang` 提供中英文（如 `currentLang.value === 'en' ? '...' : '...'`），或复用已有词典 key，保证英文界面不出现大面积中文兜底。

### 3. 布局导航、隐私面纱与命令面板
- 新建 `usePrivacyVeil.ts`：导出 `usePrivacyVeil()` 返回 `{ veilOn: Ref<boolean>, toggleVeil, setVeil }`。模块级单例 ref，开启时 `document.documentElement.classList.add('privacy-veil')`，关闭 remove；注册一次全局 keydown 监听 `Ctrl+Alt+H`（`e.ctrlKey && e.altKey && e.key.toLowerCase()==='h'`）preventDefault 切换；`beforeunload` 或登出时不持久化（刷新默认关闭，符合安全预期）。`TitleBar.vue` 中调用并加一个眼睛/眼睛划线图标按钮（lucide `Eye` / `EyeOff`），`:class="{ active: veilOn }"`，tooltip 显示快捷键。
- 在 `globals.css` 写隐私面纱规则：`html.privacy-veil .clip-text, html.privacy-veil .clip-thumb img, html.privacy-veil .ocr-snippet, html.privacy-veil .code-content, html.privacy-veil .pin-protected-blur { filter: blur(8px); transition: filter 180ms var(--ease); }`，同时确保正常态这些类也有 `transition: filter 180ms var(--ease)`（模糊不是 display:none，切换平滑）。
- `TitleBar.vue`：面包屑标题/当前页文字切换用 `<Transition name="tb-text" mode="out-in">`；搜索/命令入口文案与页内内容搜索区分（如“命令与跳转…”并保留 Ctrl K），圆角、边框和 hover 光泽更克制；暗色切换按钮加 icon 旋转/交叉淡入过渡（150ms）。
- `AppSidebar.vue`：折叠/展开宽度 240ms `var(--ease)`，文字标签 opacity 过渡同步，选中导航项保持唯一 `FxSelectionRing` 指示（不要把静态蓝底又加回来）；底部用户信息菜单已用 `<Transition>` 保留并精修曲线；同步状态小点加状态色过渡。
- `CommandPalette.vue`：现有 `<Transition name="cmdk-pop">` 补齐 leave 类（若没有则补上 `leave-active` 140ms opacity + scale 0.98），命令列表键盘焦点指示用平滑 transition（不要每行一个跳变背景且无过渡）；分组切换结果更新用 140ms 淡入，不播夸张动画。

### 4. 剪贴板工具栏与页面头部艺术化精修（T5 不碰 ClipboardView）
注意 `ClipboardToolbar.vue` 归 T6 独占，本票只能在 `prototype-v2.css` / `globals.css` 中通过全局类美化现有类名（`.clip-stats`、`.clip-stat`、`.page-head`、`.page-title`、`.clip-filter-row`、`.clip-item` 等），T6 会在自身文件做精简状态细带与行布局调整，避免双重重叠规则。你可升级 `FxPageHeader.vue`：支持 `compact?: boolean` prop（更克制标题字距），保持原 props 默认兼容，保留一次性入场动画但缩短到 380ms 内、reduce-motion 全静态（已有基础）。

### 5. vue-bits 新组件 vendor 与登录页 Aurora
- 从 `D:\work\AI\component library\vue-bits` vendor：
  - `PulseHeart.vue`：来源 `Micro/PulseHeart`，改造成适合收藏星标（props `active?: boolean`、`size?: number` 或颜色 props，emit `update:active` / click 兼容），上游 hugeicons heart 可保留或换 star（如换 star 用 lucide Star，命名 PulseHeart 也可），必须接 `./useReducedMotion`，reduced 时直接静态填充切换。
  - `SquishSwitch.vue`：来源 `Micro/SquishSwitch`，接 `./useReducedMotion`，保留 `modelValue`/`value` 合理 props（读上游原 props 为准）并写清使用注释。
  - `RefineFrame.vue`：来源 `Micro/RefineFrame`，固定宽高比媒体占位状态过渡，接 `./useReducedMotion`。
  - `Aurora.vue`：来源 `Backgrounds/Aurora`，依赖已安装 `ogl`。改造：接 `./useReducedMotion`（开启时不启动动画循环，渲染静态渐变 CSS 背景层，不创建 WebGL 或立即停帧销毁）；监听 `document.visibilitychange` 与元素 IntersectionObserver，页面不可见/组件不在视口时暂停 rAF；onUnmounted 取消 rAF、移除 resize/pointer 监听、`gl.getExtension('WEBGL_lose_context')?.loseContext()`（若上游未做则补上），颜色从 props 传入 CSS 兼容 RGB/hex 转换。上游 Aurora 若使用 shader uniforms 颜色，把颜色做成 props（默认低饱和品牌蓝 `#3A6BE0`、柔紫 `#7C6FE8`、青蓝 `#38BDF8`）。
- 在 `AuthPage.vue`：将 `Aurora.vue` 用 `defineAsyncComponent` 懒加载到右侧品牌视觉区（原右侧大片静态深色区，找到对应 template 类名后替换/叠加，确保表单左侧完全不受影响、亮暗主题都可读）。Aurora 上方叠一层深色渐变 scrim（从 `rgba(10,14,28,0.15)` 到 `0.55`）保证宣言文字对比度 >4.5；文字排版升级：小胶囊“跨设备 · 实时 · 端到端可选加密”、主宣言大字、副说明与简洁的设备同步节点连线 SVG 装饰（纯静态或一次性线条描边动画）。可用 vendor 或轻量文字 blur 一次性入场（`BlurText` 是 T4 文件，**不要 import T4 的 BlurText**，避免并行未完成 import 失败；自己在 AuthPage scoped CSS 写一次性 blur 显影，reduced-motion 关闭）。
- 更新 `components/fx/README.md`：补上本批所有新 vendor 组件（StatusMark、BlurText、HoldButton、PulseHeart、SquishSwitch、RefineFrame、Aurora）的来源、依赖、reduced-motion 改造点与使用位置，保留原教训章节。

## 验证
- 新增 Vitest：
  - `useTheme` 旧 8 主题映射到 4 新主题、allThemes 长度为 4、强调色切换写根变量、localStorage 持久化（清理 localStorage 用例后恢复）。
  - `usePrivacyVeil` 切换根 class 与 Ctrl+Alt+H 快捷键触发（测试后卸载监听或模块状态复位）。
  - 设置分类切换只渲染当前分类（若 SettingsView 依赖太多可 mock 子组件测试，或抽纯函数 `resolveInitialSection` / `parsePendingSettingsSection` 到 `settings/settingsSection.ts` 并单测）。
- 运行你的新测试文件与 `npx vue-tsc --noEmit`（其它并行票暂时错误忽略，自己负责的文件必须 0 error）。不运行 build 全量打包以免并行期间互踩 dist。
