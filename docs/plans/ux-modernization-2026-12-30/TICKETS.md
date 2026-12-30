# 并行工单总表与文件边界

全部子代理共享同一 worktree：`D:\work\java\AI-workspace\ClipSync\.worktrees\ux-modernization`，但严格在各自文件边界内编辑，**不执行 `git add` / `git commit` / `git checkout` / `git reset` / `git stash`**。由主会话验收各票后按显式路径顺序提交，避免 `.git/index.lock` 竞争。

## 公共纪律

1. 先读根 `AGENTS.md`、`docs/plans/ux-modernization-2026-12-30/SPEC.md` 与本票文件。
2. 不跑全量测试、不跑无关测试；只跑本票新增/相关的定向 Vitest 或 Flutter test，桌面端可跑 `npx vue-tsc --noEmit` 但并行期间其他票未完成的报错需注明，不替别人乱改文件。
3. 不对旧文件运行全文件 `prettier --write`（仓库历史格式不一，且并行期易冲突）；只保持所改代码块风格。
4. 不改 `package.json`、任何 lockfile，不执行 `npm install`。桌面需要的 `ogl` 由主会话统一安装。
5. 桌面端文案优先用已有 `t('key')` / `tf('key', '中文兜底')` 或 `t('key', '中文兜底')`（先查看 `useI18n` 签名），**只有 T6 可以修改 `src/desktop/src/locales/zh.json` 与 `en.json`**；其他票禁止编辑 locale JSON，避免并行覆盖。
6. 所有新增桌面动效组件接 `useReducedMotion()`；卸载清理 rAF、timer、监听器；不永久保留 `will-change` 或 `fill-mode: both/forwards`。
7. 不重启 Docker、不启动 Tauri GUI、不操作 adb（集成阶段由主会话统一负责）。

## 文件所有权矩阵（互不重叠）

| 票 | 模块 | 独占写文件范围 | 明确禁碰 |
|---|---|---|---|
| T1 | 后端性能、缓存与媒体 | `src/server/src/**`、`src/server/tests/**` | 其它目录、Docker 重启、全量测试 |
| T2 | 移动端缓存、动效与富卡片 | `src/mobile/**` | 后端、桌面端、`pubspec.yaml` 新依赖（如需先报告主会话） |
| T3 | 桌面数据层、SWR/IndexedDB、增量合并、API client | 指定 composables/data/API/新建 `src/desktop/src/services/cache/**` 与专属测试（见 `tickets/T3-desktop-data.md`） | `HomeView.vue`、`components/**`、`useTheme.ts`、locale JSON、`useClipboard.ts`（由本票独占，见明细） |
| T4 | 桌面壳、退场动效、弹窗、统一快速粘贴、版本 Diff、同步状态 Dock | `HomeView.vue`、`App.vue`、QP 文件、`components/modals/**`、`components/ui/ModalDialog.vue`、`components/ui/confirm-dialog/**`、新建 `MotionOverlay.vue` 与 `components/sync/**`、指定新 fx 组件、`lib/tauri.ts`、`src-tauri/src/lib.rs` | `components/clipboard/**`、`components/settings/**`、`styles/**`、`api/client.ts`、locale JSON、`types/index.ts` |
| T5 | 桌面视觉体系、4 主题、设置、布局导航、登录极光、隐私面纱 | `styles/**`（不含 `components/modals/modal-shared.css`）、`useTheme.ts`、`types/index.ts`（仅 ThemeStyle 部分）、`components/settings/**`、`components/layout/**`、`components/auth/**`、`components/fx/README.md`、`components/fx/FxPageHeader.vue`、本票指定新 fx 组件（含 Aurora） | `HomeView.vue`、`ModalManager.vue`、`components/clipboard/**`、`api/**`、locale JSON |
| T6 | 桌面剪贴板行/工具栏/富卡片/粘贴队列/右键与行内菜单/品牌到达光 | `components/clipboard/**`、指定 clipboard composables（`useClipboardActions.ts`、`useClipboardOperations.ts`、`useClipboardKeyboard.ts`）、`utils/lineDiff.ts` 或专属工具与测试、locale `zh.json`/`en.json` | `HomeView.vue`、`styles/**`、`components/modals/**`、`composables/clipboardLoad.ts`、`clipboardState.ts`、`clipboardCache.ts`、`useClipboard.ts`（T3 独占） |

详细工单见 `tickets/T1-*.md` 至 `tickets/T6-*.md`。
