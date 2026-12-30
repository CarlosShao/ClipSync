# ClipSync 功能建议实施任务书（2026-10-26）

> **给执行 agent 的话**：本文档由 2026-10-25 全端深度审计的 agent 撰写，基于两轮逐文件代码审读，代码锚点以当日代码为准（当日有一批安全修复落地，行号可能有 ±20 漂移，**执行前先 grep 锚点符号复核**）。全程中文输出。每条工单自包含：目标 / 现状代码依据 / 实施方案 / 验收标准 / 避坑。

## 全局约定（执行前必读）

- **技术栈**：server = Node ESM + Express 5 + PG（`src/server`）；desktop = Vue3 + Tauri2（`src/desktop`，前端 `src/`，Rust `src-tauri/`）；mobile = Flutter（`src/mobile`）；admin = React + antd（`src/admin-console`）。
- **不要依赖项目文档**，一切以代码为准（审计已证实文档与实现有漂移）。
- **手机送修中（2026-10-25 起）**：移动端改动只做静态验证（`flutter analyze` + `flutter test`），不做真机/模拟器验证，问题记录即可。
- **桌面端由用户自己启动**：不要替用户构建/启动 Tauri 应用；可跑 `npm run lint` / `npx vue-tsc --noEmit` / `npx vitest run`。
- **后端是 dev 环境跑在 Docker**（`docker-compose.dev.yml`，容器名 `clipsync`，端口 3001）：改动后需重启该容器（`docker compose -f docker-compose.dev.yml up -d --build clipsync`）。
- 各端测试基线（2026-10-25 修复后全绿）：server 1276 用例 / desktop 248 / admin 163 / mobile 28。改完必须保持全绿。
- **数据库迁移**：新迁移从 **093** 开始编号（092_nickname_unique 已占用；历史上有 011/031/090 重复编号，不要效仿）。
- **新增 env 键**必须同步进根目录 `.env.development.example` / `.env.production.example`（2026-10-25 刚按代码真实键清单重写过，别让它再漂移）。
- **桌面端 CSP 已收紧**（`tauri.conf.json`：`script-src 'self'`，无 unsafe-inline/eval）：新前端代码不得引入内联 script 或 eval 类库。
- 若新增管理台端点：记得挂 `requirePerm` 细粒度权限键并同步 `routes/admin/roles.js` 的 PERM_CATALOG（有启动期死键自检会报警）。
- 剪贴板敏感数据口径：`content_encrypted` 存密文、`content_preview` 存预览、`ocr_text` 可搜索；新功能写库时遵守同口径。

## 优先级总览

| 批次 | 工单 | 一句话 | 预估 |
|------|------|--------|------|
| P0（先做） | F-01 | 快速粘贴接通高频接口 | 0.5 天 |
| P0 | F-02 | 误复制撤回（全端删除广播） | 1 天 |
| P0 | F-03 | 敏感内容按需落地（不自动进剪贴板） | 1.5 天 |
| P1 | F-04 | 版本历史用户入口 | 1 天 |
| P1 | F-05 | 套餐用量仪表盘 | 0.5 天 |
| P1 | F-06 | 分享链接：阅后即焚/密码/次数 | 1 天 |
| P1 | F-07 | 桌面端会话自助管理 | 0.5 天 |
| P2 | F-08 | 剪贴板 RAG 问答 | 3~5 天 |
| P2 | F-09 | AI 自动打标归档 | 2~3 天 |
| P2 | F-10 | 显式设备投送 | 2 天 |

依赖关系：F-03 依赖 protection 模块已有解锁机制（现成）；F-08 依赖 aiMemories（现成）；其余互相独立，可并行。

---

## F-01 快速粘贴窗口接通高频接口【P0】

**目标**：桌面端 quick-paste 窗口（快捷键唤起）默认展示高频 + 最近条目，提升日常手感。

**现状依据**：后端 `GET /api/clipboard/frequent`（`src/server/src/routes/clipboard.js` 约 336 行）已返回高频统计，**前端无人消费**（全仓 grep `/frequent` 仅 server 侧命中）。quick-paste 窗口在 `src/desktop/src/`（搜 `quick-paste` / `resize_qp_window`，Rust 侧窗口名 `quick-paste`）。

**实施方案**：
1. 桌面端 quick-paste 数据加载处：并发拉 `/api/clipboard/frequent`（取前 5）与首屏列表，高频分组置顶展示（标题"常用"）。
2. 条目点击行为与现有列表一致（复制并关闭窗口）。
3. 高频接口失败静默降级（不阻塞首屏）。

**验收**：`npx vitest run` 全绿；`npm run tauri dev` 后快捷键唤起 quick-paste，顶部出现"常用"分组，点击某条目窗口关闭且系统剪贴板变为该内容。

**避坑**：quick-paste 是独立窗口（tauri.conf.json windows 列表含 `quick-paste`），数据请求走同一 `api()` 封装（`src/desktop/src/api/client.ts`），token 从 configStore 取，别在子窗口里另起一套鉴权。

---

## F-02 误复制撤回（复制后短窗口内全端删除）【P0】

**目标**：复制了敏感内容后，在源设备上 3~5 秒内可"撤回"，条目从所有设备删除。

**现状依据**：WS 已有 `clipboard_deleted` / 批量删除消息类型（`src/server/src/ws/server.js` 消息分发与 `src/mobile/lib/services/ws_service.dart` `_handleMessage` 的 `clipboard_deleted` 分支都已实现）；REST 删除路由 `DELETE /api/clipboard/:id`（clipboard.js 约 1073 行）删除后会触发广播（**执行前 grep `clipboard_deleted` 确认广播触发点的准确位置与 payload 形状**）。

**实施方案**：
1. 桌面端：上传成功创建条目后（`src/desktop/src/composables/clipboardUpload.ts`），在列表项或全局 toast 显示 5 秒"撤回"按钮；点击 → `DELETE /api/clipboard/:id` → 其他端经既有 WS 广播自动删。
2. 移动端：`clipboard_provider.dart` 新条目插入后同样给 5 秒撤回入口（SnackBar 即可）。
3. 服务端无需改动（复用删除路由）；若希望撤回同时清"已写入本机系统剪贴板"的状态，桌面端调用现有 `set_clipboard_content` 写回空串不可取——保持简单：只删远端条目，本机剪贴板交给用户手动覆盖（在 toast 文案说明"已从所有设备移除"）。

**验收**：桌面复制 → 手机列表出现 → 桌面点撤回 → 手机列表 3 秒内消失（真机部分因送修改为：静态验证 + 单测 mock WS 消息后 provider 状态删除）。单测：撤回动作调用 DELETE 且 toast 超时消失。

**避坑**：撤回按钮的条目 id 要用创建响应返回的 id（clipboardUpload 已拿到），别列表重查一次（竞态）。

---

## F-03 敏感内容按需落地（不自动进对端系统剪贴板）【P0】

**目标**：标记为敏感的条目同步到其他设备后**只入列表、不自动写入系统剪贴板**，用户点"解锁并复制"才落地。解决"复制密码=全设备明文剪贴板"的信任问题。

**现状依据**：protection 模块已完整（`src/server/src/routes/protection.js`：`/setup` `/unlock` `/recovery` `/rotate-password` `/remove` `/status/:itemId`；条目级加密 `protectionCrypto.js`）；桌面已有 sensitive 标记（`PUT /api/clipboard/:id/sensitive`，clipboard.js 约 861 行）与 `useItemPassword` 组合式（`src/desktop/src/composables/useItemPassword.ts`）。

**实施方案**：
1. 约定信号：条目 `metadata.isSensitive === true` 或 protection 状态存在时，视为"按需落地"。
2. 各端接收 WS `new_clipboard` / 列表加载时，敏感条目**跳过"自动写入系统剪贴板"**这一步（桌面在 `useClipboard.ts` 的接收链路；移动端在 `clipboard_provider.dart` / `ws_provider.dart` 的回写链路——两处都有"新条目自动回写剪贴板"逻辑，执行前 grep `set_clipboard` / `Clipboard.setData` 定位）。
3. 列表项渲染 🔒 图标 + "点击解锁复制"动作：桌面走 protection unlock 流程（现成）；移动端同接口。
4. 源端标记入口：条目右键 →"标记为敏感"（桌面已有 sensitive 路由，补 UI 即可）。
5. 可选增强（时间允许）：标记动作同时把条目转 protection 加密存储（走 `/setup` 后的加密链路），不强制。

**验收**：桌面标记一条文本敏感 → 手机列表出现 🔒 条目但系统剪贴板未变 → 点解锁输密码后复制成功（真机部分静态验证+单测）。单测覆盖：接收敏感条目不触发剪贴板写入（mock 判断调用次数为 0）。

**避坑**：`new_clipboard` 的 WS payload 里 metadata 是否随发？执行前查 `ws/server.js` 广播 payload 组装处；若 payload 不含 metadata，方案改为：接收端对新条目先 `GET /api/clipboard/:id`（或列表接口的 sensitive 字段）判定后再决定是否回写——宁可多一次查询也不裸发。

---

## F-04 剪贴板版本历史用户入口【P1】

**目标**：条目详情可查看/恢复历史版本。

**现状依据**：服务端每次 `PUT /api/clipboard/:id` 覆盖前**自动落版本**（index.js 启动注释与 `utils/versionManager.js`，含自动清理调度）；`routes/versions.js` 已有版本查询/回滚路由（挂载 `/api/versions`）。**缺的只是前端入口**。

**实施方案**：
1. 桌面端条目详情（DocPreviewModal 或条目操作菜单）加"历史版本"入口：拉 `GET /api/versions`（先读该路由确认参数：按 clipboard_item_id 查询）。
2. 版本列表展示 version_number / change_description / created_at + 预览；单条"恢复"调回滚路由，恢复后刷新条目。
3. 权限口径与该路由现有中间件保持一致（执行前读 versions.js 的挂载链）。

**验收**：修改一条剪贴板内容两次 → 详情里出现 2 条历史 → 恢复第 1 版 → 列表内容回到旧值。

**避坑**：版本回滚本身也会触发"覆盖前落版本"（好事，不要绕过）；UI 上要说明"恢复也会产生新版本"。

---

## F-05 套餐用量仪表盘【P1】

**目标**：桌面端设置页显示 存储已用/上限、条目数/上限、设备数/上限。

**现状依据**：`GET /api/storage`（`src/server/src/routes/storage.js`，F0.3 已实现，中间件组合与 media 对齐）；套餐上限可从 plan limits 链路拿（`utils/planLimits.js` / subscriptionCheck 注入的 plan 信息；移动端订阅接口 `GET /api/subscriptions/current` 也带计划信息）。

**实施方案**：
1. 桌面端设置页（SettingsView）或侧栏底部加"用量"卡片：`api('GET','/api/storage')` + 订阅计划上限 → 三行进度条。
2. 超过 80% 变橙色、100% 红色；Free 用户卡片带"升级"按钮跳订阅页（已有订阅入口）。

**验收**：Free 账号登录可见三行进度条且与实际条数相符；上传一张图后存储占用增长。

**避坑**：`/api/storage` 响应字段先读 storage.js 的 res.json 确认命名（camelCase 还是 snake），别猜。

---

## F-06 分享链接：阅后即焚 / 访问密码 / 次数上限【P1】

**目标**：把分享链接（`src/server/src/routes/sharedLinks.js`）从"带过期时间的公开 URL"升级为可控分享。

**现状依据**：`shared_links` 表已有 token / file_path / expires_at；创建/取用/下载路由齐全（公开取用 `/public/:token` 无登录，下载 `realpathUnderSharedBase` 守卫已审计确认安全）。

**实施方案**：
1. 迁移 093：`shared_links` 加列 `max_views INT NULL`、`view_count INT DEFAULT 0`、`access_password_hash TEXT NULL`（bcrypt）。
2. 创建接口接收三个可选参数（校验：max_views ≥ 1；密码 4~32 位）。
3. 公开取用/下载 handler：顺序校验 过期 → 密码（下载请求带 `?pw=` 或 header，用 bcrypt.compare，**失败响应与过期失效同壳 410/404 防探测**）→ 次数（`UPDATE ... SET view_count = view_count+1 WHERE token=$1 AND (max_views IS NULL OR view_count < max_views) RETURNING`，原子判定，RETURNING 空即视为失效）。
4. 前端（桌面分享对话框 + 创建表单）加三个控件；取用端输密码的简单输入页（下载走浏览器，密码经 query 传递后**立即从历史替换** `history.replaceState`）。
5. 管理台不动（内部工具）。

**验收**：设 max_views=1 → 第一次下载成功第二次 410；设密码 → 无密码 401/410、正确密码可下；过期语义不回归。

**避坑**：view_count 判定必须用上面的原子 UPDATE，不要"先 SELECT 再 UPDATE"（并发下超次）；密码错误计数暂不限流（公开 token 本身 32 字节随机，爆破面小），若要加可复用 apiLimiter 的 IP 桶。

---

## F-07 桌面端会话自助管理【P1】

**目标**：设置页可查看自己的所有登录会话并一键下线其他会话。

**现状依据**：`GET /api/sessions`（列表）与 `DELETE /api/sessions/:sessionId`（吊销）已存在且有测试（`tests/auth-session-revoke.test.js` 直测该路由）；管理台已有管理员版页面可抄 UI 结构（`src/admin-console/src/pages/security`）。

**实施方案**：
1. 桌面设置页加"登录设备/会话"区块：列表展示 device_name / platform / ip / last_active / 是否当前会话（当前会话由响应 `isCurrent` 标记——字段名以路由响应为准）。
2. 非当前会话行给"下线"按钮 → DELETE → 成功后刷新列表；若下线的是本会话（防御）则走登出流程。
3. 吊销后对应 JWT 由服务端 jti 黑名单立即失效（链路现成，无需前端处理）。

**验收**：双端登录 → 桌面会话页看到移动端会话 → 下线 → 手机下次请求 401 走重登（真机部分静态验证）。

**避坑**：下线按钮对 `isCurrent` 行禁用（防自锁，管理台同款处理）。

---

## F-08 剪贴板 RAG 问答【P2 · 大件】

**目标**：支持"从我复制过的内容里找 X"——对剪贴板历史（文本 + OCR 文本）做检索增强问答。

**现状依据**：AI 底座庞大且模块化：`routes/aiChat.js`（SSE 流式）、`routes/aiConversations.js`、`routes/aiMemories.js`（长程记忆）、`routes/aiTools.js`（工具调用框架，4500+ 行，已有按 userId 查询剪贴板的工具实现）、`utils/aiContext.js` / `aiKnowledge.js`。feature flag `enable_ai_agent` 全链路门控现成。

**实施方案（两步走）**：
1. **第一步（关键词版，1~2 天）**：新增 AI 工具 `search_my_clipboard`（在 aiTools.js 注册一个工具：入参关键词/时间范围，查 `clipboard_items` 的 content_preview/ocr_text ILIKE + 时间过滤，返回 top-N 摘要）。用户在 AI 面板自然语言问"上周复制的 API 地址"→ 模型自动调工具 → 回答带来源条目引用（点击跳转列表）。**先不做向量**。
2. **第二步（向量版，视效果）**：如需语义检索，用 PG `pgvector`（需迁移装扩展）对文本+OCR 建 embedding（写入时后台任务生成，AI 供应商的 embedding 接口经 aiProviders 路由已可配）。embedding 生成失败不阻塞入库。

**验收**：复制几条内容后，AI 面板问"我复制过的包含 clipchain 的内容"能列出并引用；flag 关闭时工具不可用。

**避坑**：aiTools 的工具注册格式先读现有工具（如 get_profile）照抄结构；工具返回内容要做长度截断（剪贴板可能很大，塞满上下文）；**绝不把 content_encrypted 解密后送 AI**——只送 content_preview/ocr_text 这类本来就是明文索引的字段。

---

## F-09 AI 自动打标与自动归档【P2】

**目标**：新条目异步自动打标签（代码/链接/地址/疑似密码/普通文本），并可选自动归档进收藏夹分类。

**现状依据**：`workflowRules.js`（"当…时自动…"规则引擎已存在，`services/workflowEngine.js`）；收藏夹为 ltree 层级（`favorite_collections.path`，自动建分类走现有创建路由）；aiTools 工具框架见 F-08。

**实施方案**：
1. 规则引擎加一种内置动作 `auto_tag`：条目创建后（上传 handler 或 WS 广播处挂钩，选服务端单点）异步跑。
2. 打标第一版**用规则不用模型**（零成本零延迟）：正则分类——URL、邮箱、IP、代码特征（`{`/`;`/缩进/关键字）、疑似密码（长度≥12 且含大小写数字符号且无空格）、电话/身份证模式。命中写入 `metadata.autoTags`。
3. 可选联动：规则配置"带 X 标签自动加入 Y 收藏夹"（workflowRules 已有动作框架，加一种动作类型）。
4. 前端：列表项展示标签 chip；筛选器加"按标签"（列表接口 whereClause 已支持扩展，见 clipboard.js 列表查询组装处）。
5. 模型增强版（可选）：对"普通文本"再异步问一次便宜模型给语义标签，失败静默。

**验收**：复制一个 URL → 数秒内列表出现 `链接` 标签；配置规则后自动进入指定收藏夹。

**避坑**：异步打标不能阻塞上传响应（挂 after-response 或队列）；疑似密码标签**只写标签不要把内容送任何模型**。

---

## F-10 显式设备投送【P2】

**目标**：桌面右键条目 →"投送到手机"，目标设备通知栏确认后落地（区别于隐式全端同步）。

**现状依据**：WS 按设备定向寻址现成（`ws/server.js` 的 `connections: Map<userId, Map<deviceId, ws>>`，`forceDisconnectDevice` 演示了按 deviceId 找连接）；通知中心持久化+推送齐全（`services/notificationService.js` + `sendNotification`）；移动端本地通知 `local_notification_service.dart` 已有。

**实施方案**：
1. 服务端加 `POST /api/devices/:id/push`（authenticateToken + 现有 device 归属校验 + apiLimiter）：body 带 itemId；handler 从 connections 找目标设备连接，发 `{type:'device_push', itemId}`；离线则走 sendNotification 兜底（通知带 itemId，点击拉取）。
2. ws/server.js 消息分发加 `device_push` 类型出口（单向服务端→端，不需要客户端 case）；移动端 `ws_service.dart` `_handleMessage` 加 `device_push` 分支：按 F-03 的落地策略写入（默认询问/通知，不直接进剪贴板）。
3. 桌面端条目菜单加"投送到…"子菜单（列出本账号在线设备，设备列表接口现成 `GET /api/devices`）。
4. 投送动作写审计（logAuditEvent 现成）。

**验收**：桌面投送到手机 → 手机通知栏出现 → 点击后条目可复制（真机静态验证；单测 mock WS 消息验证 handler 分支）。

**避坑**：`device_push` 的 payload 只带 itemId 不带内容（内容让端自己拉，避免 WS 1MB 限制与敏感面）；离线设备用通知的 data 字段带 itemId，移动端点通知先鉴权再拉取。

---

## 建议执行顺序与验收纪律

1. 按 F-01 → F-02 → F-05 → F-07 → F-04 → F-06 → F-03 →（F-10 → F-09 → F-08）顺序，前七条都是小件，每完成一条跑对应端全量测试再进下一条。
2. 每条完成后给用户**视觉验收流程**（页面/路由/操作/预期结果，含回归项）。
3. 移动端部分一律静态验证 + 记录待真机项；等手机回来统一补验。
4. 涉及数据库迁移的（F-06 必需，F-08 二阶段），迁移文件放 `src/server/src/db/migrations/`，编号从 093 递增。
