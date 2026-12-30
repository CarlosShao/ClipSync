# T1 — 后端性能、增量同步、Redis 元缓存与媒体缩略图

## 独占写范围
- `src/server/src/**`（建议集中在 `routes/clipboard.js`、`routes/media.js`、`routes/device.js`、`routes/templates.js`、`db/migrate-manager.js` 或现有 `.sql` 自动迁移机制、`utils/clipboardSync.js` / `utils/readCache.js` 新文件）
- `src/server/tests/**`（只新增本票专属测试文件，或只在确有必要时修改与本票直接相关的测试）

严禁修改 `src/server/package.json`、lockfile、根目录配置，严禁重启 Docker 容器，严禁改前端。

## 开工前核实
- 先读 `src/server/src/db/migrate-manager.js` 与 `src/server/src/db/migrate.js`，确认新 SQL 迁移是被 `.sql` 文件扫描执行还是必须登记到 migration 数组；确保 094 能被 dev 启动流程真正执行且幂等。
- 读 `clipboard_items` 表字段（有 `updated_at`）和现有 `sync-deletions` 墓碑表实现，复用已有删除流水结构。

## 必做项
1. **索引迁移（094）**：幂等创建匹配 `user_id, archived, pinned DESC, created_at DESC` 的复合索引（pinned 表达式与 `ORDER BY (COALESCE(metadata->>'pinned','false'))::boolean DESC` 对齐）；尝试 `CREATE EXTENSION IF NOT EXISTS pg_trgm`，对 `content_preview` 与 `ocr_text` 建 `gin_trgm_ops` 索引（若扩展权限失败只记录 warn，不让整迁移失败；SQL 文件若无法局部 catch 则用 PL/pgSQL `DO $$ BEGIN ... EXCEPTION WHEN OTHERS THEN RAISE WARNING ... END $$;` 包裹）。
2. **列表 SQL 与游标**：
   - `GET /api/clipboard` 默认响应结构完全兼容（`items` 与 `pagination.page/limit/total/totalPages`）。
   - 新增可选 `cursor`（不透明 base64url 编码 pinned/created_at/id，防 OFFSET 深翻页与插入错位），有 cursor 时返回 `pagination.nextCursor` 和 `hasMore`，total 可用近似/可选或首次 count（保持旧字段类型为 number）。实现必须防 SQL 参数注入，非法 cursor 返回 400。
   - 列表返回补 `updatedAt`（`item.updated_at`），保留 `ocrText`、`contentPreview`、`metadata`。
   - 避免无搜索无复杂筛选场景下不必要的慢查询；可将首页 COUNT 与 items 并行查询（注意 PG pool 单 client 不并行同一 client，用 `pool.query` 两个 Promise 可行）或减少重复计算，不破坏事务/一致性语义。
3. **增量端点**：`GET /api/clipboard/changes?since=<ISO>&limit=100`（限流与鉴权沿用路由中间件；校验 ISO 时间与 limit 上限 200）。查询当前用户 `updated_at > since` 且未归档过滤规则与主列表一致的变更行（含 `view` 参数可选 archive），连同删除墓碑表（先查现有 `sync-deletions` 用的表名）中 `deleted_at > since` 的 `deletedIds`，返回 `{ items: [...], deletedIds: [...], serverTime, hasMore }`。
4. **Redis 用户版本与读多写少缓存**：
   - 新建 `src/utils/clipboardCache.js` 或 `readCache.js`：封装安全 Redis `get/setEx/del`（复用 `getRedisClient()`，Redis 未配置或异常时静默降级 null，绝不 500）。
   - 设备列表 `GET /api/devices` 按 `userId` 缓存 10s–30s，并在 `device.js` 所有写/删除/注册成功后按该用户前缀精准失效（不要扫全库 `KEYS *`；把 key 记为 `devices:v1:<userId>` 单 key 即可精准 del）。如 `routes/device.js` 内所有写入口都能覆盖则接入，否则只对单一路由内可控写路径做短 TTL + 精确 del。
   - 不缓存剪贴板正文列表到 Redis；可选实现 `INCR clipsync:clipver:<userId>` 版本号并在响应头 `X-Clipboard-Version` 暴露（非必须，若做需在增删改处一致 bump；不做版本号也必须保留时间增量端点）。
5. **媒体缩略图**：
   - `/api/media/:id/preview` 接受 `w`（允许 64/128/256/600，或 clamp 到 32..600），缩略图输出尺寸与缓存文件名绑定（如 `thumb_w128_<hash>.webp`），生成一次后磁盘复用；原图不存在或缺 thumbnail 时按现有逻辑兜底，不抛未捕获异常。
   - 响应 `Cache-Control: private, max-age=31536000, immutable` 与稳定 `ETag`（文件 size + mtimeMs 或 metadata imageHash + w），请求带匹配 `If-None-Match` 时返回 304。确保鉴权后才返回 ETag 私有内容。
6. **定向发送（做安全小步实现）**：检查 `src/ws/server.js` 是否有按 userId 内指定 deviceId 发送的底层函数（不要改 WS server 若风险大）。若有，可在 `clipboard.js` 增加 `POST /:id/send`（body `{ targetDeviceId }` 校验 UUID、目标设备归属当前用户且在线、源条目归属当前用户）通过定向 WS 发送 `{ type: 'clipboard_direct', targetDeviceId, item: <列表项摘要，绝不含未加密敏感全文/密码保护正文> }`；若无现成按连接筛选机制，不强行实现并在结果报告中说明，留待分享链接路径。

## 验收与定向测试
- 新增 `src/server/tests/ux-modernization.test.js`（或拆多个新文件），用 mock pool / 纯函数测试：cursor 编解码与非法值、增量 since 参数校验与 user 参数、Redis 降级不抛错、preview `w` 白名单与 ETag 工具函数。
- 对改动过的每个 `.js` 文件运行 `node --check <file>`。
- 运行 `npx vitest run tests/<你新增的测试文件>`（cwd `src/server`），不得跑全量测试。
- 更新本票完工说明（回复给主会话）：列出新增/修改文件、API 请求响应示例、测试实际结果、是否有迁移编号需要重启时执行。
