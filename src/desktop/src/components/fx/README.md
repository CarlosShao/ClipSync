# fx/ — 动效组件层（vendor 自 vue-bits）

来源：https://github.com/DavidHDev/vue-bits
本地库：`D:\work\AI\component library\vue-bits`（含 COMPONENT-INDEX.md 组件速查索引）
拉取时间：2026-09-25 · 上游 commit `07c0f76`
许可证：MIT + Commons Clause（应用内集成 OK，不能单独出售本库）

## 文件清单与相对上游的改动

| 文件                  | 来源                                                         | 改动                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Waves.vue`           | `src/content/Backgrounds/Waves/Waves.vue`                    | ① 移除鼠标跟随圆点及其 CSS 变量写入 ② canvas 按 devicePixelRatio 缩放（≤2x），修复高分屏线条发虚 ③ 接 `useReducedMotion`：命中时只渲染静态单帧并停掉 rAF/鼠标监听，运行中切换实时生效                                                                                                                                                                                       |
| `DecryptedText.vue`   | `src/content/TextAnimations/DecryptedText/DecryptedText.vue` | 接 `useReducedMotion`：命中时直接渲染静态明文，不启动 scramble 定时器                                                                                                                                                                                                                                                                                                       |
| `CountUp.vue`         | `src/content/TextAnimations/CountUp/CountUp.vue`             | 接 `useReducedMotion`：命中时直接渲染终值文本，不启动弹簧 rAF 与 IntersectionObserver                                                                                                                                                                                                                                                                                       |
| `StarBorder.vue`      | `src/content/Animations/StarBorder/StarBorder.vue`           | ① 内层去掉上游落地页写死的暗色底/内边距/边框，slot 透传自带外观 ② 圆角参数化（`borderRadius` prop，默认 `var(--radius-md)`）③ 亮度增强：orbit 透明度 70%→95%、渐变亮核加宽（4% 实心/12% 淡出）——浏览器 1:1 复现实测上游参数在 1-2px 边缘缝里不可见。纯 CSS 动画，由全局 reduce-motion CSS 通道自动压制。光色对比度由调用方控制：`color-mix(var(--primary) 70%, white)`      |
| `FxSpotlightCard.vue` | `src/content/Components/SpotlightCard/SpotlightCard.vue`     | ① 去掉写死的 `rounded-3xl border p-8`，容器外观交给调用方 class ② 接 `useReducedMotion`：命中时不监听 pointermove，保留一处静态柔光 ③ 坐标/颜色走 CSS 变量 + rAF 合帧直写 DOM（零组件重渲染）④ 光斑放在 `z-index:-1` + `isolation:isolate` 的「自身背景之上、内容之下」夹层，slot 子元素保持原 flex/block 布局                                                              |
| `FxMagnet.vue`        | `src/content/Animations/Magnet/Magnet.vue`                   | ① 接 `useReducedMotion`：命中时不挂任何指针监听 ② pointermove 按 rAF 合帧 + rect 带 250ms 缓存（上游每个事件同步读 rect）③ transform 直写 DOM，不走 ref 响应式 ④ 滚动/缩放令 rect 缓存失效 ⑤ 上游 API 全保留                                                                                                                                                                |
| `FxGlitchText.vue`    | `src/content/TextAnimations/GlitchText/GlitchText.vue`       | ① 去掉写死外观（text-white / font-black / clamp 字号 / cursor-pointer / `bg-[#0b0b0b]`），字号字色跟随宿主，伪元素底色由 `glitchBg` 传入 ② Tailwind 任意值类 + 全局 `animate-glitch` 关键帧换成 scoped 原生 CSS（关键帧改名 `fx-glitch-clip` 防撞）③ 偏离量与红/青阴影色参数化（上游 ±10px 只适合超大标题）④ 接 `useReducedMotion`：命中时 `is-static` 直接不生成两片伪元素 |
| `FxLatticeLoader.vue` | `src/content/Micro/LatticeLoader/LatticeLoader.vue`          | ① 接 `useReducedMotion`：命中时晶格静止为「全亮」字形、且不再启动计时器 —— 不能只靠 `html.reduce-motion *` 兜底，那条会把 animation-duration 压成 0.01ms 从而停在 idle 关键帧（全暗、看不出在加载）② 关键帧与类名 `ll-*`/`lattice-*` → `fxl-*`，避免全局注入撞名 ③ 上游 `prefers-reduced-motion` 块保留                                                                     |
| `FxGradualBlur.vue`   | `src/content/Animations/GradualBlur/GradualBlur.vue`         | ① 接 `useReducedMotion`：命中时强制 `animated=false` 且不建立 IntersectionObserver ② 注入样式 id 改名 `fx-gradual-blur-styles` ③ 默认 `zIndex` 1000 → 12（上游 1000 是落地页全屏遮罩用，应用内会盖住抽屉/弹层）                                                                                                                                                             |
| `FxSelectionRing.vue` | **新增（本项目，非 vendor）**                                | 通用「滑动选中环」：把列表选中态从「跳过去」变成「180ms 滑过去」。放进任意 `position: relative` 的列表容器做子元素，传入选中 key 即可；也支持 hover 驱动（`active` 传 hovered key）。两轮迭代的产物，见下方「焦点环三代」                                                                                                                                                   |
| `useReducedMotion.ts` | 新增（本项目）                                               | fx 统一动效开关：`prefers-reduced-motion`（系统）∨ `html.reduce-motion`（设置页开关），任一命中即 true。模块级单例监听，随应用生命周期存活                                                                                                                                                                                                                                  |

### 2026-12-30 UX Modernization 批次（vendor 与项目封装）

| 文件 | 来源 | 依赖 | reduce-motion 与清理改造点 | 使用位置 |
| --- | --- | --- | --- | --- |
| `StatusMark.vue`（本批接入） | `Micro/StatusMark` | 零重型依赖 | 接 `useReducedMotion`：空闲虚线环/同步旋转弧/完成勾在减少动画下静止显示 | 同步状态 `SyncStatusDock`（`HomeView` 挂载） |
| `BlurText.vue`（本批接入） | `TextAnimations/BlurText` | 零重型依赖 | 接 `useReducedMotion`：低强度一次性 blur + opacity 显影，reduced 直接静态文本 | 品牌短句/特定标题（T4） |
| `HoldButton.vue`（本批接入） | `Micro/HoldButton` | 零重型依赖 | 接 `useReducedMotion`：长按液面填充，reduced 下点击二段确认，保留键盘可达与 timer 清理 | 危险/确认操作（各消费方按需引入） |
| `PulseHeart.vue` | `Micro/PulseHeart` | `lucide-vue-next`（上游 hugeicons 心形改为 Star/Heart） | 接 `./useReducedMotion`：一次性 star 缩放 + 扩散环，reduced 仅静态填充切换；props 支持 `active`/`liked`、`size`，emit `update:active`/`change`/`click`；清理 timer/rAF | 收藏星标通用封装（SPEC §9.3，供主会话集成） |
| `SquishSwitch.vue` | `Micro/SquishSwitch` | `motion-v` | 接 `./useReducedMotion`（替换上游 motion-v 内置只认系统偏好的开关）：阻尼拉伸弹簧，reduced 时 `x.jump` 无拉伸；同时支持 `v-model` 与 `checked`/`change`；卸载 `controls.stop()` | 设置/外观示例开关（不替换既有 `Switch` 逻辑） |
| `RefineFrame.vue` | `Micro/RefineFrame` | 零重型依赖 | 接 `./useReducedMotion`：去掉上游多 canvas 像素马赛克，保留 queued/loading → ready 的 blur/saturate/scale 过渡；reduced 直接清晰终态、停扫光 | 图片详情/缩略图占位（按需消费） |
| `Aurora.vue` + `aurora-color.ts` | `Backgrounds/Aurora` | `ogl`（已装） | 接 `./useReducedMotion`：reduced 时**不创建 WebGL**，直接静态 CSS 渐变层，运行中开启立即销毁 context；`document.visibilitychange` + `IntersectionObserver` 不可见即停帧；颜色 uniform 只在 `colorStops` 变化时重算；卸载取消 rAF、解绑 resize/visibility/IO、`WEBGL_lose_context.loseContext()` | 仅 `AuthPage.vue` 通过 `defineAsyncComponent` 懒加载（不进主包） |

> 曾 vendor `Animations/ClickSpark`（整页点击粒子），实测在效率工具里属于「为用组件而用组件」，
> 视觉验收被否，已连同其 `useThemeColor` 桥一起删除。**教训**：环境类/装饰类动效必须先问
> 「它替用户解决了什么问题」，答不上来就不接。

## 焦点环三代（两次被否的教训，别再走回头路）

| 代  | 做法                                                                                                                                                                                       | 结果                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1  | 3×20px accent 小胶囊 + **只有键盘导航才播滑动**（鼠标移入瞬间吸附）                                                                                                                        | ❌ 被否：「还是之前的效果，只是多了个小蓝色凸起」。小胶囊看不出"选中态在移动"；而最自然的验收方式是拿鼠标上下扫，一扫就命中吸附分支 = 等于没做动效 |
| v2  | 换成整行大小的 accent 环，**键盘鼠标都播**；撤掉行自身的静态 accent 边框（避免双指示器打架）；expo-out 曲线；`transitionend` 补测行高变化                                                  | ✅ 确认「有那味儿了」                                                                                                                              |
| v3  | 提炼成通用组件铺到全站列表：加 `variant`（`ring` 空心 / `fill` 实心胶囊）与 `bar`（左侧 accent 竖条随胶囊一起滑）；测量改用 `ResizeObserver`（容器 + 目标各一个）替代 `transitionend` 补丁 | 本轮                                                                                                                                               |

**两条硬规则**：

1. **绝不做「只有键盘才播/鼠标才播」的模态分支**——验收的人大概率用鼠标，分支会让效果直接消失。要削手感就削时长，不要削触发条件。
2. **一个列表只能有一个选中指示器**。接环之前先看该行/该项有没有静态的高亮（背景、边框、左侧竖条）；有就撤掉，把配色/字重这类"状态"变化留下。静态底 + 滑动环同时存在就是两个指示器打架。

## 以后往 fx/ 加组件的硬性清单

1. **从本地库复制原文，再做最小定点修改**（不要手抄转录）。
2. 必须接 `useReducedMotion()`——上游组件一律不处理 reduce-motion，这是全站既有承诺。
   分两类接法，别搞混：
   - **纯 CSS 类**（StarBorder、FxGlitchText 的静态态）：全局 `html.reduce-motion *` 那条
     `animation-duration: 0.01ms` 只能压时长，压不出「正确终态」。要保证命中时是**有意义的静止画面**，
     不能是动画关键帧停在半路（FxLatticeLoader 就是踩过这个坑）。
   - **JS 类**（rAF / 定时器 / 指针监听）：必须真的停手（停帧、清 timer、解绑监听），
     并 watch 开关做运行中热切换，而不是只靠 CSS 兜底。
3. 颜色：优先由调用方传入。DOM/CSS 侧绑主题 token；canvas/WebGL 内解析不了 `var()` 的，用 `useThemeColor` 解析后传入。
4. 节奏对齐全站纪律：`--ease` 曲线，hover 160ms / 面板 260ms / dock 280ms；环境类动画保持慢速、低对比。
5. 卸载清理 rAF / 监听器 / WebGL context（上游大多自带，改动时别删）。
6. 在上表登记来源路径与改动点；文件头保留来源注释，保持与上游可 diff。

## 拉取新组件

- 本地（推荐，离线可用）：复制 `D:\work\AI\component library\vue-bits\src\content\<分类>\<Name>\<Name>.vue`；
  或读 `public\r\<Name>.json` 取 `files[0].content`（shadcn 兼容 registry，JSON 内含 dependencies 声明）。
- 在线：`npx shadcn@latest add https://vue-bits.dev/r/<Name>.json`
- ⚠ 严禁 `npm i vue-bits`：npm 上同名包是无关的 Vue 2 表单库。
- ⚠ 优先挑**零第三方依赖**的组件（索引里带 ⭐）。项目已按需引入 `motion-v`、`ogl`（仅 Aurora 使用且由 AuthPage 懒加载）；
  `gsap`/`three` 仍未安装，禁止擅自新增依赖。

## 剪切板模块的接入位置（本批）

| 位置                                                                         | 组件              | 说明                                                            |
| ---------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------- |
| 统计卡 × 4                                                                   | `FxSpotlightCard` | 光标聚光（`.clip-stat` 直接挂在组件根上，卡片外观不变）         |
| 工具栏主 CTA「新建剪贴」 / 抽屉底部「复制」                                  | `StarBorder`      | accent 绕边流光，与登录页同一套配方                             |
| 列表滚动容器底沿                                                             | `FxGradualBlur`   | 磨砂渐隐；只在「下面还有内容」时渲染，滚到底自动撤掉            |
| 空态标题                                                                     | `DecryptedText`   | 解密揭示（`useOriginalCharsOnly`：中文只在原字形间打乱）        |
| 空态主 CTA                                                                   | `FxMagnet`        | 磁吸跟随（只在空态这种稀疏区域用，列表里一律不上）              |
| 加载失败标题                                                                 | `FxGlitchText`    | 故障抖动，`enableOnHover` 默认静态                              |
| 首屏骨架 / 页内 AI 等待态                                                    | `FxLatticeLoader` | 晶格加载                                                        |
| 剪贴板列表 / 左侧边栏 / 收藏条目 / 收藏夹树 / 模板库 / 设备 / 通知 / AI 会话 | `FxSelectionRing` | 滑动选中环；`active` 传选中 key，无选中语义的列表传 hovered key |

## 收藏页的接入位置

| 位置 | 组件 | 说明 |
| --- | --- | --- |
| 统计卡 × 4（收藏总数/本月新增/标签/在线设备） | `FxSpotlightCard` | 与剪贴板工具栏同一套聚光配方（`STAT_SPOT`） |
| 空态标题 × 3（加载失败/无收藏/无匹配） | `DecryptedText` | 与剪贴板空态一致：`useOriginalCharsOnly` + 居中逐字揭示 |
| 视图切换（网格/列表） | `FxSelectionRing` `axis="x"` | **横向**分段控件，必须显式 `axis="x"` |
| 条目列表（列表视图）/ 收藏夹树 | `FxSelectionRing` | 列表视图 hover 驱动（`ring`）；树用 `activeNodeId`（`fill` + `bar`） |
| 分组头 chevron | 已有 CSS | `transition: transform 160ms` + `rotate(90deg)`，无需改动 |

**刻意没接的**：网格卡片（`.fav-card`）。网格是二维布局，环只有纵向位移时同行左右移动会**瞬移**（要接必须 `axis="both"`）；而 `.fav-card` 已有 hover 抬升 + 边框 + 阴影三件套，再加一层环是四重叠。**宁可少接，不要堆。**

## 模块接入进度（换会话/换模型时照这张表接）

| 模块 | 状态 | 已接内容 |
| --- | --- | --- |
| 登录页 | ✅ 完成 | 右侧品牌区懒加载 `Aurora` 极光（ogl 独立 chunk）+ scrim + 一次性 blur 显影，左侧保留原表单交互 |
| 剪贴板 | ✅ 完成 | 实时状态细带（统计卡可展开）+ 行内一键复制 + 到达一次性流光 + 代码/色票/链接/OCR 富卡 |
| 收藏页 | ✅ 完成 | 见上「收藏页」表 |
| 左侧边栏 / 设置页子导航 / AI 侧栏 | ✅ 完成 | `FxSelectionRing`（`fill`，`axis` 默认 y）+ `HomeView` `KeepAlive` 子页切换过渡 |
| 模板库 / 设备 / 通知 | ✅ 完成 | `FxSelectionRing`（模板用 `ring`，设备/通知 hover 驱动）+ 子页保活 |
| 快捷粘贴浮窗（QuickPaste） | ✅ 已统一 | 桌面 Tauri 环境统一走独立常驻 Spotlight 浮窗（激活去抖、服务端搜索、尺寸比对跳过 setSize），非 Tauri 回退本地 `QuickPastePanel`（Lucide 图标 + Transition） |
| 全站弹窗 / 确认框 / PIN / 公告 / 右键与行内菜单 | ✅ 完成 | 基于 `MotionOverlay` 统一进出场过渡（保留 reduced-motion 退化、Esc 栈顶消费与焦点归还） |
| 版本历史 / 同步状态 | ✅ 完成 | `VersionHistoryModal` 自实现 LCS 行 Diff（inline/split）+ `SyncStatusDock` 使用 `StatusMark` |

### 下一批要接时先读这 5 条（都是踩过的坑）

1. **`axis` 必须按布局维度显式选**：纵向列表 `y`（默认）、横向分段控件 `x`、二维网格 `both`。选错 = 环"跳"而不是"滑"。
2. **一个选中态只能有一个指示器**：接环之前先撤掉该处的静态高亮（背景/边框/左竖条），只保留"配色/字重"这类状态变化。
3. **`fill` 的着色不要再退回 `--accent-light`**：它在各主题只有 5%-14%，在扁平大色块面板上被实测判为"没效果"。现在用 accent 16% + 1px accent 34% 边框。
4. **绝不做"只有键盘才播 / 只有鼠标才播"的模态分支**：验收的人大概率用鼠标，分支会让效果直接消失。
5. **别对旧文件跑 `prettier --write`**：这个仓库的文件是按不同 prettier 配置（根 `printWidth 100` / `src/desktop` `120`）甚至默认配置混着写的，一跑就大面积重排无关行（曾把 `FavoritesView.vue` 变成 1548 行 diff）。新代码按所在文件的既有风格写，只格式化自己新增的片段。

