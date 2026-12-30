# 集成与最终验收清单（主会话专用）

## 1. 收票与提交策略

- 6 个子代理在 `.worktrees/ux-modernization` 并发写互不重叠的文件集，不自行 git commit。
- 每完成一票，主会话：
  1. 核对 `git status --short` 是否出现该票越界改动（若有越界改动先检查是否与别票冲突，必要时还原或手工迁移）。
  2. 只 `git add <本票显式文件路径>` 并 `git commit -m "<type>(<scope>): <描述>"`，不 `git add -A`（直到全部收齐后再清理未跟踪文件）。
  3. 对 T4（Rust QP 改动）与 T5（package.json `ogl`）分开原子提交或按主题合并提交，保留可读历史。

## 2. 跨票契约与集成检查点（收齐后必须核对）

1. **T3 ↔ T4/T6**：
   - `useClipboard.ts` 返回 `applyRealtimeMessage(data)`、`isRevalidating`，`loadClipboardItems({ silent: true })` 可用；`clipboardState.ts` `ClipItem` 含 `ocrText`、`contentKind`、`contentVersion`。
   - `HomeView.vue` WS handler 走增量 `applyRealtimeMessage`，`registered` 重连走 `syncDeletions + loadClipboardItems({silent:true})`，无回退成每次 `clip.refresh()` 清空多页。
   - `ClipboardTableRow.vue` 有常驻一键复制、`clipsync-row-click-mode` 切换、`.ocr-snippet` 与 `.code-content` 类名；`row-enter` 有一次性到达高光且不被 `overflow:hidden` 裁掉下拉菜单。
2. **T4 ↔ T5 设置跳转契约**：
   - `ModalManager.vue` 假 `twoFA` 已移除，按钮写 `sessionStorage['clipsync-pending-settings-section']` 并 dispatch `clipsync:open-settings-section`。
   - `HomeView.vue` 监听该事件只写 sessionStorage + `switchSub('settings')`，不重复 dispatch。
   - `SettingsView.vue` 在 `onMounted`、`onActivated` 与 window 事件里读取并 remove sessionStorage，右侧单分类渲染、`subPage:'security'` 跳真实安全设置。
3. **T4 ↔ T5 QP 与新建剪贴**：
   - 检查 T4 对“新建剪贴”按钮与“快速粘贴历史”的处理是否自洽，没有丢失手动新建文本剪贴的入口。
   - Rust `lib.rs` `#[tauri::command]` 已注册进 `generate_handler!` / `invoke_handler!`，与 `lib/tauri.ts` 命令名大小写完全一致。
4. **T5 主题与 locale**：
   - `ThemeStyle` 改动未破坏 `types/index.ts` 其它导出；`allThemes` 4 项，`ModalManager` 和 `ThemeSubPage` 都不再写死 8 主题色。
   - `locales/zh.json` 与 `en.json` 解析有效；T6 与 T5/T4 之间若存在英文回退中文标签，集成阶段给高频新标签补统一双语 key（主会话负责，收票后改不冲突）。
5. **后端向后兼容**：
   - `GET /api/clipboard` 默认分页响应字段（`items` 与 `pagination.total/page/limit/totalPages`）不变，管理台/旧移动端不受影响。
   - 迁移 094 幂等且会被启动迁移器真正执行（检查是否同时需要登记到 `migrate-manager.js`）。
   - `/api/media/:id/preview` 默认不带 `w` 的行为兼容旧客户端，ETag/304 在鉴权之后。
6. **安全红线**：
   - E2E 解密明文与密码保护明文不写持久缓存（IndexedDB/localStorage）；登出清 IndexedDB 用户缓存。
   - 移动端 `CacheService` 磁盘文件名不泄露搜索词且带 user scope，切号不串数据。
   - 代码高亮 `v-html` 经 DOMPurify；OCR 用文本插值 `<mark>`。

## 3. 定向验证矩阵（不跑无关全量测试）

| 端 | 验证项 | 命令（cwd） |
|---|---|---|
| 桌面 Vue | 类型检查 0 error | `npx vue-tsc --noEmit`（cwd `src/desktop`） |
| 桌面 Vue | 本批新增测试 + fx 既有测试 + modal 既有测试 | `npx vitest run src/services src/utils src/composables/__tests__ src/components/ui src/components/modals src/components/clipboard/__tests__ src/components/settings/__tests__ src/components/fx`（cwd `src/desktop`，若目录过宽改为显式文件列表） |
| 桌面 Vue | 生产构建（验证懒加载 chunk 拆分、Aurora 按需、无 import 缺失） | `npm run build`（cwd `src/desktop`；构建产物 dist 不入 git） |
| 桌面 Rust | QP 命令编译检查 | `cargo check --manifest-path src/desktop/src-tauri/Cargo.toml`（长编译设足 timeout；按约定不启动桌面 GUI） |
| 后端 | 语法检查 + 本批测试与 clipboard/media 直接相关既有测试 | `node --check`（变更文件）+ `npx vitest run <相关测试文件>`（cwd `src/server`） |
| 后端 dev 环境 | 使用主仓库 dev compose（挂载主目录 `src/server`），合并 dev 后启动 DB/Redis/API 并重启 API 容器，跑迁移与健康检查，再 curl 验证 `/api/clipboard` 契约与 `/api/app/maintenance` | `docker compose -p clipsync -f docker-compose.dev.yml up -d` / `docker restart clipsync`（在合并回主目录后执行） |
| 移动端 | 静态分析与定向测试 | `flutter pub get`、`dart analyze`（本批文件）、`flutter test test/ux_modernization_test.dart`（cwd `src/mobile`） |
| 移动端 | 若 `adb devices` 有真机：构建 debug APK、adb install、启动、抓 `adb logcat` 过滤异常 | `flutter build apk --debug`、`adb install -r`、`adb shell monkey -p ...`（主会话执行） |

## 4. 合并到 dev 与并行会话处理

- 合并前先检查 `dev/cnb` 分支指针与 `.worktrees/stepcode-feature-audit-fixes` 是否有新提交；在主 worktree（主分支为 `dev/cnb`）确认工作树干净再合并 `stepcode/feature/ux-modernization`。
- 若 `dev/cnb` 已有另一会话新提交：在 feature worktree 先 `git merge dev/cnb` 或直接在主 worktree merge 特性分支并解冲突，合并后再跑一轮上面的最小验证矩阵，确保不是合并前通过、合并后退化。
- 远端：`origin`（GitHub）本机此前 443 超时，`cnb` 正常。推送按项目双远端约定尝试两个远端，GitHub 若仍网络不可达如实报告，不强推、不改远端 URL。
- 桌面端遵循项目约定不替用户启动；移动端有真机则由 agent 安装启动验证；后端 dev 容器由 agent 按需启动/重启。

## 5. 最终验收实测记录（2026-12-30）

- **合并**：特性分支 `stepcode/feature/ux-modernization` 已以 merge commit `290df211` 合入开发主分支 `dev/cnb`（仓库开发主分支为 `dev/cnb`，无独立 `dev` 分支），并成功推送 `cnb` 与 `origin` 双远端。
- **桌面端**：合并后主目录 `npx vue-tsc --noEmit` exit 0；19 个定向 Vitest 测试文件 **162/162 passed**；`npm run build`（含 vue-tsc + vite）通过，`Aurora.vue`（ogl）拆分为约 51 KB 独立懒加载 chunk，行内代码高亮改用 `highlight.js/lib/core` 按需注册后 `HomeView` chunk 由约 1.5 MB 降至约 607 KB（gzip 约 200 KB）。集成阶段顺带修复了 `globals.css` 注释内 `*/` 提前闭合的历史隐藏语法错误。Rust 新增命令 `toggle_quick_paste_window` 经 T4 `cargo check` 通过（exit 0）。按项目分工未由 agent 启动桌面 GUI，由用户自行重启 Tauri。
- **后端**：Docker dev（`docker-compose.dev.yml`，项目名 `clipsync`）已基于主目录代码重新启动，迁移 `093` 与 `094` 在真实 PostgreSQL 库应用成功（094 首次在全新库暴露了 `archived` 列在 postMigrations 才创建的顺序问题，已在 SQL 开头加幂等 ADD COLUMN 修复并验证）；复合索引、两个 `pg_trgm` GIN 索引与 `trg_clipboard_items_touch_updated_at` 触发器均已入库。`/api/health` HTTP 200。在容器内用真实 JWT + Postgres 执行 8 项冒烟断言全部通过（分页游标不重复、非法 cursor/日期 400、收藏更新进入 `/changes`、定向 `/send` 不存在设备 404 / 未开 WS 在线状态设备 409），测试数据已全部清理。另补派生多尺寸缩略图 `thumb_w*.webp` 定期清理（不影响标准 `thumb_*.jpg`）。
- **移动端**：
  - `flutter test test/ux_modernization_test.dart` 8/8 通过（颜色解析、缓存用户隔离与 SHA-256 文件名、颜色/链接/OCR/倒计时/隐私面纱卡片、外部链接 scheme 白名单与原生 ACTION_VIEW 调用）。
  - 修复仓库原有 `android/app/build.gradle.kts` 顶层 `java.util.Properties()` 被 Project 扩展遮蔽导致的脚本编译失败（改顶部 `import java.util.Properties`）。
  - `flutter build apk --debug` **构建成功**（含改动的 `MainActivity.kt` Kotlin 编译通过）。
  - 通过 adb 安装到在线真机设备 `emulator-5554`（型号 `2509FPN0BC`，Android 9），`Success` 安装成功并启动（PID 3907）。logcat 显示 `CacheService initialized with memory limit: 100, disk limit: 51200KB` 及首帧 `ErrorReportService initialized` 正常完成，无 `FATAL EXCEPTION`、无 Dart/Flutter 运行时异常（有一条 Android 9 下 Flutter SDK 自身的 `UiModeManager$ContrastChangeListener` ClassNotFound 信息级提示，为 API 版本检测固有日志，不影响运行）。
