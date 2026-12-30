# 2026-12-30 审计修复 + 新需求规格与工单

> 工作树：`D:/work/java/AI-workspace/ClipSync/.worktrees/stepcode-feature-audit-fixes`
> 分支：`stepcode/feature/audit-fixes`（基于 `dev/cnb`，基线提交 `8bec0528` 已包含 2026-10-25 审计修复）
> 约束：全程中文输出；子代理**不要**执行 git commit / push；只改自己票面列出的文件；按全局规则只跑与改动相关的最小测试；桌面端不构建/不启动 Tauri 应用（由用户启动），移动端真机不可用（只做 `flutter analyze` / `flutter test` / Gradle 静态验证）。

## 一、总目标

1. 修复 2026-12-30 审计发现的 P0/P1/可快速落地的 P2 问题。
2. 新增**反馈 → GitHub Issues 同步**（对齐 Lexicon 实现，接入 fixloop 自动化修复），覆盖 server / 桌面端 / 移动端 / 管理台。
3. 新增**移动端应用内自动更新**（下载 APK + 校验 SHA-256/签名 + 拉起系统安装），并补齐**桌面端启动自动检查更新**。

---

## 二、需求 1：反馈 → GitHub Issues（对齐 Lexicon）

### 2.1 服务端契约（T1）

- 环境变量（`.env.development.example` / `.env.production.example` 补注释）：
  - `GITHUB_TOKEN`：GitHub PAT（issues:write + contents:write，用于附件 release 资产）。未配置时跳过同步，不影响反馈落库。
  - `GITHUB_FEEDBACK_REPO`：默认 `CarlosShao/ClipSync`。
  - `GITHUB_FEEDBACK_LABELS`：默认 `feedback`（逗号分隔，创建 issue 时带上）。
  - `GITHUB_FEEDBACK_RELEASE_TAG`：默认 `feedback-attachments`（附件托管在 GitHub Release 资产）。
- `POST /api/feedback` 请求体扩展（向后兼容）：
  - 原有：`title`（≤200）、`category`（feature/bug/performance/ui/other）、`content`（≤5000）、`contact?`（≤200）、`appVersion?`、`platform?`。
  - 新增可选：`attachments: Array<{ name: string, mimeType: string, size?: number, dataUrl: string }>`；最多 5 个；mimeType 白名单 `image/png`、`image/jpeg`、`image/webp`、`text/plain`；单文件 ≤ 8MB；总计 ≤ 20MB；`dataUrl` 必须是 `data:<mimeType>;base64,<base64>`；size 若传必须与解码字节数一致。
  - 校验失败返回 400 `{ error, code }`（沿用现有风格，新增稳定 code：`FEEDBACK_ATTACHMENT_*`）。
- 落库后**尽力而为**同步 GitHub（原则同现有邮件：落库成功即 200）：
  1. 有附件时先上传到 GitHub Release（tag 不存在则创建，同 Lexicon 做法），得到 `browser_download_url`。
  2. 创建 Issue：标题 `[<Category>] <title>`（Category 映射 Feature/Bug/Performance/UI/Feedback，标题截断 120 字符内）；正文包含反馈内容、联系方式、提交人信息（userId/email/nickname，可空）、appVersion、platform、ticket id、提交时间、附件链接列表、分隔线。
  3. 结果回写 `feedback_tickets` 新列：`github_issue_number INTEGER`、`github_issue_url TEXT`、`github_sync_error TEXT`、`github_synced_at TIMESTAMPTZ`。
  4. 同步失败不抛出、不影响响应；记录 `github_sync_error` 并 `logger.warn`。
- 响应新增字段：`githubSynced: boolean`、`githubIssueNumber: number | null`、`githubIssueUrl: string | null`（保留原有字段）。
- 迁移 `093_feedback_github_issue.sql`：加上述 4 列（`ADD COLUMN IF NOT EXISTS`）+ 新增权限键 `admin.feedback.view`（`permissions` 表 `ON CONFLICT DO NOTHING` + 授予 `super_admin` 与 `admin` 角色，参考 065 迁移写法）。
- 管理台 API：`GET /api/admin/feedback`（`requirePerm('admin.feedback.view')`）：分页列表，支持 `page`（默认 1）、`pageSize`（默认 20，≤100）、`status`、`category` 过滤；返回 `{ code: 0, data: { items: [...], total, page, pageSize } }`，item 含 `id/title/category/content/contact/appVersion/platform/status/emailSent/emailError/githubIssueNumber/githubIssueUrl/githubSyncError/githubSyncedAt/createdAt/userId`。挂载在 `routes/admin/index.js`（`adminRouter.use('/feedback', ...)`），并在 `routes/admin/roles.js` 的 `PERM_CATALOG` 增加 `{ permKey: 'admin.feedback.view', name: '查看用户反馈工单', category: 'operations' }`。
- 测试：`src/server/tests/feedback.test.js` 用 mock `global.fetch` 覆盖：同步成功（校验 URL/labels/标题/正文）、附件上传、GitHub 500 仍返回 200 且记录 `githubSyncError`、未配置 token 跳过同步、附件校验 400。

### 2.2 移动端反馈入口（T5）

- 设置页（`SettingsScreen`）新增「意见反馈」入口 → 路由 `/feedback` → 新页面 `screens/feedback_screen.dart`。
- 表单：分类选择（feature/bug/performance/ui/other）、标题（必填 ≤200）、详细描述（必填 ≤5000）、联系方式（可选 ≤200）、可选图片附件（`image_picker` 的 `pickMultiImage`，最多 5 张，单张 ≤8MB，总 ≤20MB；转 base64 dataUrl 随请求提交）。
- 提交调用 `POST /api/feedback`（Bearer，经 `TokenStore`），附带 `appVersion`（`package_info_plus`）、`platform`（android/ios）、`attachments`。
- 成功提示并展示（可复制）GitHub Issue 链接（如有返回 `githubIssueUrl`）；失败给出明确错误。
- i18n：`app_en.arb` + `app_zh.arb` 新增键，运行 `flutter gen-l10n` 更新生成文件。

### 2.3 桌面端反馈（T6）

- 现有 `FeedbackDialog` / `FeedbackSubPage` 继续走 `POST /api/feedback`（服务端改完即自动同步 GitHub）。
- 成功态若返回 `githubIssueUrl`，展示「已同步到 GitHub Issue」与可点击链接（用现有外部打开方式）；未同步则展示原成功文案。

### 2.4 管理台反馈页（T8）

- 新增页面 `/feedback`（导航「系统」分组或「配置」分组，权限 `admin.feedback.view`）：表格展示反馈工单（时间、标题、分类、平台/版本、提交人、邮件状态、GitHub Issue 链接、同步错误 tooltip），支持分页与 status/category 筛选；只读。
- 同步更新 `src/admin-console/src/mocks/handlers.ts`、`api/types.ts`、`router/index.tsx`、`layouts/AdminLayout.tsx`（navGroups）及 `navGroups.test.ts` 期望清单。
- 版本发布页（releases）：平台 JSON 提示补充 `android` 条目说明（见需求 2 契约）。

---

## 三、需求 2：移动端 + 桌面端自动更新

### 3.1 服务端移动端更新接口（T3）

- `GET /api/app/updates/android?versionCode=<int>&abi=<string>&cid=<string>`（公开只读，挂在现有 `/api/app` 下）：
  - `versionCode` 缺失或非非负整数 → 400 `{ error: 'versionCode is required' }`。
  - 取最新已发布 `app_releases`（复用 `getLatestPublishedRelease()`）；若其 `platforms.android` 不存在/不合法 → 204。
  - 仅当 `platforms.android.versionCode > 请求 versionCode` 才下发；灰度分桶沿用 `/updates/latest` 的 sha1(`${cid||ip}:${version}`) % 100 逻辑；未命中 → 204。
  - 200 返回：
    ```json
    {
      "versionName": "<release.version>",
      "versionCode": 2,
      "notes": "...",
      "pubDate": "ISO",
      "forceUpdate": false,
      "apk": { "url": "https://...", "size": 12345, "sha256": "<64hex>", "signingCertSha256": "<64hex>" }
    }
    ```
- 管理台发布校验（`routes/admin/releases.js` 的 `validatePlatforms`）：当存在 `android` 键时，校验 `url`（http(s)）、`versionCode`（正整数）、`size`（正整数）、`sha256`（64 位 hex）、`signingCertSha256`（64 位 hex）；其余平台保持原规则（url 必填）。
- 测试：新增 `src/server/tests/mobile-update.test.js`（版本比较、204、400、灰度、返回结构），并更新 releases 校验相关测试。

### 3.2 移动端原生更新器（T7，Kotlin）

- 新建 `src/mobile/android/app/src/main/kotlin/com/clipsync/clipsync_mobile/UpdaterChannel.kt`，在 `MainActivity.configureFlutterEngine` 注册 `MethodChannel('clipsync/updater')`。
- 方法契约：
  - `getAppInfo` → `{ versionName, versionCode, packageName, signingCertSha256, supportedAbis }`（versionCode 用 longVersionCode，API<28 用 versionCode；签名证书取当前应用签名证书 SHA-256）。
  - `canInstall` → `{ allowed: boolean }`（API<26 恒 true；否则 `canRequestPackageInstalls()`）。
  - `requestInstallPermission` → 已允许返回 `{ allowed: true }`；否则跳 `ACTION_MANAGE_UNKNOWN_APP_SOURCES`，返回 `{ allowed: false }`。
  - `downloadAndInstall({ url, sha256, size, signingCertSha256 })`：仅允许 HTTPS（debug 构建允许 http）；校验参数格式；校验 `canInstall()`；校验当前应用签名证书 == `signingCertSha256`；用 `DownloadManager` 下载到 `getExternalFilesDir(DIRECTORY_DOWNLOADS)/ClipSync-update-<ts>.apk`；轮询状态并节流向 Dart 回发 `updateProgress`（`{ downloaded, total }`）；完成后校验文件大小与 SHA-256，失败删文件并 reject；成功用 `FileProvider` + `ACTION_VIEW` 拉起系统安装界面，resolve `{ launched: true }`；超时 15 分钟。
- 清单：`AndroidManifest.xml` 增加 `<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>` 与 `<provider>`（authority `${applicationId}.updater.fileprovider`，`androidx.core.content.FileProvider`，`res/xml/updater_file_paths.xml` 配置 external-files-path/cache-path）。
- 如 `androidx.core` 不可用，在 `android/app/build.gradle.kts` 补依赖（先检查现有依赖块）。
- 新增 `scripts/publish-mobile-release.mjs`：参数 `--apk --version-name --version-code --notes-file`；用 `apksigner` 读签名证书 SHA-256；计算 size/sha256；打印可直接粘贴进管理台 releases `platforms.android` 的 JSON（可选 `--upload-release` 用 `GITHUB_TOKEN` 上传 APK 到 GitHub Release 并输出最终 url）。不要引入新 npm 依赖（用 Node 内置 fetch/child_process）。

### 3.3 移动端更新 UI / 服务（T5，Dart）

- 新建 `services/update_service.dart`：
  - 通过 `MethodChannel('clipsync/updater')` 调 `getAppInfo`/`canInstall`/`requestInstallPermission`/`downloadAndInstall`，并监听原生 `updateProgress` 回调（暴露进度 Stream/ValueNotifier）。
  - `checkForUpdate()`：GET `$baseUrl/api/app/updates/android?versionCode=<versionCode>&abi=<primaryAbi>&cid=<stable bucket>`；204 → null；200 → `AndroidUpdateInfo`。
  - 自动检查节流：SharedPreferences `last_update_check_at`，24 小时一次；`auto_check_update` 开关默认 true。
- 设置页新增「检查更新」行：显示当前版本（`PackageInfo` 或 `getAppInfo`）；点击检查 → 有更新弹 Dialog（版本、更新说明、大小、发布时间；`forceUpdate=true` 时不可取消、无「稍后」）；确认后：`canInstall` 不通过先 `requestInstallPermission` 并提示返回重试；否则调用 `downloadAndInstall`，进度 Dialog 显示百分比；成功后提示已拉起安装界面；错误本地化。
- 启动自动检查：登录后首页首帧后触发（静默、节流），发现更新弹同一 Dialog。
- 路由 `AppRoutes.feedback = '/feedback'`、更新无需新路由（Dialog 即可）。
- i18n：新增反馈与更新相关键（中英），运行 `flutter gen-l10n`。
- 测试：`test/update_service_test.dart`（解析/版本比较/节流可用纯逻辑函数）、`test/feedback_api_service_test.dart`（payload 构造/错误处理）；保持 `flutter analyze --no-fatal-infos` 通过。

### 3.4 桌面端自动检查更新（T6）

- 现有：`AboutView.vue` 手动检查 + 安装；`HomeView.vue` 监听托盘事件调用 `runUpdateCheck()`。
- 新增：应用启动后（HomeView 挂载完成，延迟约 8s）静默调用 `checkForUpdates()`；若有更新且未被该版本跳过（localStorage `clipsync-update-dismissed-<version>`），展示非阻塞更新提示（可复用/新增更新条或弹窗）：显示版本 + 「立即安装 / 稍后」；`force_update` 时不可跳过；已是最新/失败静默（不 toast 打扰）。
- 设置：AboutView（或通用设置）新增「启动时自动检查更新」开关（localStorage `clipsync-auto-check-update`，默认开启），关闭后不自动检查但保留手动按钮。
- i18n：`locales/zh.json` / `en.json` 补键。
- 测试：为新增的纯逻辑（是否应提示/节流/版本记录）加 vitest 用例（如有可测纯函数）；运行 `npx vue-tsc --noEmit` + 相关 vitest。

---

## 四、审计修复工单

### T2 服务端审计修复（`general`）
1. `src/server/src/db/migrate.js`：迁移执行包 PostgreSQL advisory lock（`SELECT pg_advisory_lock(918273645)` / finally 中 `pg_advisory_unlock`），避免 cluster 多 worker / multi 多容器并发迁移竞态。
2. `src/server/src/middleware/subscriptionCheck.js`：`getPlanByName` 加进程内 TTL 缓存（60s，导出 `invalidatePlanCache()`），把每请求的 `logger.info('[SubscriptionCheck] User:', …)` 降为 `logger.debug`。
3. `src/server/src/routes/admin/plans.js`：套餐写操作后调用 `invalidatePlanCache()`（先查该文件实际写入点）。
4. `src/server/src/index.js`：补齐挂载一致性——`/api/subscriptions`、`/api/notifications`、`/api/sessions`、`/api/surveys` 缺少的 `csrfProtection` / `apiLimiter`（Bearer 下 csrf 自动放行，不破坏现有调用；确认测试不回归）。
5. 删除死文件 `src/server/src/routes/health.js`（无任何 import）。
6. 统一 `index.js` 启动日志版本号（`version: '0.3.0'` 与 banner `v0.1.0` 不一致，统一读 `src/server/package.json` 或统一为 `0.1.0`）。
7. 为缓存/锁补充最小单测（能纯函数化就纯函数化；跑改动相关测试）。

### T4 运维 / CI / 监控（`general`）
1. `.github/workflows/deploy.yml`：移除引用已删除 `k8s/` 的 `deploy-k8s`、`rollback-if-failed` job 及 `release` job 中的 kustomize 步骤；保留 tag 触发创建 GitHub Release 的能力（更新源依赖 GitHub Releases 资产）。确保 YAML 语法有效。
2. `.github/workflows/ci.yml` 的 deploy job：在 `git reset --hard origin/master` 前备份服务器上被跟踪的 `nginx/nginx.conf`、`nginx/conf.d/clipsync.conf`（cp 到 `/tmp`），reset 后恢复，避免冲掉生产现场 nginx 配置。
3. 新增 `.github/workflows/desktop.yml`：`src/desktop/**` 变更触发；node 22；`npm ci`；`npx vue-tsc --noEmit`；`npm run lint`；`npm test`。
4. 新增 `.github/workflows/mobile.yml`：`src/mobile/**` 变更触发；`subosito/flutter-action@v2`（`channel: master`，对齐本地 3.52.0-0.2.pre）；`flutter pub get`；`flutter analyze --no-fatal-infos`；`flutter test`。
5. 监控：
   - `monitoring/prometheus/prometheus.yml`：移除指向 dev 端口 5433/6380 的 `clipsync-db` / `clipsync-redis` blackbox TCP 探测；改为 `clipsync-ready` 黑盒 HTTP 探测 `http://host.docker.internal:3000/api/ready`（module http_2xx，503 即失败，覆盖 DB/Redis/文件系统依赖）。
   - `monitoring/prometheus/rules/clipsync-alerts.yml`：把 `DatabaseUnavailable` / `RedisUnavailable` 合并为 `BackendDependenciesUnavailable`（`probe_success{job="clipsync-ready"} == 0`，for 1m，critical）。
   - 删除被跟踪的 `monitoring/prometheus/metrics-token`（物理删除），新增 `monitoring/prometheus/metrics-token.example`（说明：值与服务端 `METRICS_TOKEN` 一致，部署时生成/挂载，禁止提交真实值）；`.gitignore` 增加 `monitoring/prometheus/metrics-token`。
   - `.gitignore`：增加 `.qoder/`、`.trae/`（历史遗留跟踪文件由主会话清理）；移除 `src/desktop/src-tauri/Cargo.lock` 忽略行（Cargo.lock 必须入库）。
   - `docker-compose.monitoring.yml`：镜像固定到具体稳定版本（prometheus/alertmanager/grafana/blackbox/node-exporter），`GF_SERVER_ROOT_URL` 用 `${GRAFANA_ROOT_URL:-http://localhost:3002}`。
   - `docker-compose.multi.yml`：postgres/redis 不再对宿主发布端口（`ports: []`），避免公网暴露。
6. `src/desktop/src-tauri/Cargo.toml`：version 由 `0.1.0` 改为 `0.1.1`（对齐 package.json / tauri.conf.json）。

### T6 桌面端（`general`）
- 见 §3.4 + §2.3。
- 文件所有权：`src/desktop/src/**`（含 locales）、必要时 `src/desktop/src-tauri/src/lib.rs`。

### T5 移动端 Dart（`general`）
- 见 §2.2 + §3.3。
- 文件所有权：`src/mobile/lib/**`、`src/mobile/test/**`（不要改 `src/mobile/android/**`、`pubspec.yaml` 依赖版本）。

### T7 移动端原生 + 发布脚本（`general`）
- 见 §3.2。
- 文件所有权：`src/mobile/android/**`、`scripts/publish-mobile-release.mjs`。

### T8 管理台（`general`）
- 见 §2.4 + §3.1 的 releases 页面提示。
- 文件所有权：`src/admin-console/src/**`。

### 主会话负责（T0）
- 仓库卫生：`git rm -r --cached src/bak src/components .qoder .trae audit-out-day2 gui-test-screenshots` 并删除磁盘遗留（`_c_smoke.mjs`、admin-console 散落 png）；删除 5 个未引用桌面组件（T6 完成后确认无引用）。
- 提交 `Cargo.lock`（T4 取消 ignore 后）。
- `.env.*.example` 缺键补齐（与 T1 协调后）。
- 行尾 renormalize 单独提交（视时间，不阻塞）。
- 汇总验证、最终提交、汇报。

### 明确暂缓（写入 backlog，不在本轮执行）
- 拆分超大文件（`aiTools.js` 4928 行、`AIModelSettingsPanel.vue` 3354 行等）—— 高风险重构，另立专项。
- 测试盲区（`e2e/error-recovery/stress` 整文件 skip）—— 需真实环境/时间预算，另立专项。
- 域名三处统一（shared/Rust/Dart）、桌面 token 迁移系统钥匙串、移动端离线队列加密 —— 架构级改动，维持现状。

---

## 五、实施结果（2026-12-30）

T1–T8 全部落地，T9 集成收尾完成。验证摘要：

- server：`node --check` 通过；eslint 改动文件 0 error；8 个相关测试文件 79 用例通过（含反馈同步、管理台反馈、移动端更新接口、套餐缓存、迁移锁）。
- desktop：`vue-tsc --noEmit` 通过；新增/相关 vitest 14 用例通过；eslint 改动文件 0 error。
- mobile：`flutter gen-l10n` 成功；新增单测 30 用例通过；`flutter analyze --no-fatal-infos` 0 error（仅既有 warning/info）。
- admin-console：`tsc -b` 通过；166 用例全过（顺带修复 `devicesSubscriptions.test.ts` 的时间敏感用例）；eslint 0 error。
- 集成补丁：`/api/feedback` 专用 JSON body 上限（默认 32mb，`FEEDBACK_JSON_BODY_LIMIT`）；提交 `src/desktop/src-tauri/Cargo.lock`（版本 0.1.1）；`.env.*.example` 补 `FEEDBACK_JSON_BODY_LIMIT` / `ENCRYPTION_ALGORITHM`。
- 部署前置：迁移 093 需应用；生产需配置 `GITHUB_TOKEN`（issues:write + contents:write）；`monitoring/prometheus/metrics-token` 需在服务器现场生成（内容 = `METRICS_TOKEN`）；Android 发版用 `scripts/publish-mobile-release.mjs` 生成 `platforms.android` 并录入管理台发布单。
