# T3 — 桌面数据层：SWR/IndexedDB、缩略图缓存、增量合并与请求治理

## 独占写文件（只准改下列文件与本票新建的专属文件）
- `src/desktop/src/composables/clipboardState.ts`
- `src/desktop/src/composables/clipboardCache.ts`
- `src/desktop/src/composables/clipboardLoad.ts`
- `src/desktop/src/composables/clipboardObjectUrls.ts`
- `src/desktop/src/composables/useClipboard.ts`
- `src/desktop/src/api/client.ts`
- `src/desktop/src/api/clipboard.ts`（只改与列表/内容/增量相关的函数，不破坏现有导出）
- 新建目录 `src/desktop/src/services/cache/**`（如 `clipboardDb.ts`、`querySnapshotCache.ts`、`thumbnailCache.ts`）
- 新建 `src/desktop/src/utils/clipboardContent.ts`（纯函数：`detectContentKind`、`ocrHighlightParts` 等）
- 测试：只新增 `src/desktop/src/composables/__tests__/clipboardUx*.test.ts`、`src/desktop/src/services/cache/**/*.test.ts`、`src/desktop/src/utils/__tests__/clipboardContent.test.ts`，以及因你修改 `api/client.ts` 直接相关的测试（若现有 `client` 测试断言全量行为变化需同步更新，但不要改其它业务测试）。

严禁碰：`components/**`、`views/**`、`HomeView.vue`、`styles/**`、`lib/tauri.ts`、`useClipboardActions.ts`、`useClipboardOperations.ts`、`useClipboardKeyboard.ts`、locale JSON、`package.json`/lockfile。若发现 `useClipboard.ts` 某导出被 T6 调用，保持向后兼容不删签名。

## 必读与接口契约
先读 SPEC §3.1、§3.2、§9.1、§9.4。你提供给 T4/T6 的冻结契约：
- `useClipboard()` 返回新增 `applyRealtimeMessage(data: any): boolean` 和 `isRevalidating: Ref<boolean>`；原 `refresh` 仍是手动强制拉取（但应保留 selected）。
- `ClipItem` 增加 `ocrText?: string`、`contentKind?: 'text'|'code'|'color'|'link'|'image'|'file'`、`contentVersion?: string`（映射服务端 `updatedAt` 或 createdAt）。

## 必做项

### 1. 内容缓存重写（`clipboardCache.ts`）
- 内存 `Map` LRU：上限 300 条、总字符量约 8M chars（折算字节约 16MB 或按 UTF-16 长度 8M 上限）；启动异步从 IndexedDB 水合最近条目（不阻塞首屏），旧 localStorage `content-cache-v2` 做一次性读取合并后删除 localStorage 旧 key（控制不阻塞，迁移失败可忽略）。
- `cacheContent(id, content, opts?: { persist?: boolean; version?: string })`：
  - 默认全文不截断（超大单条如 >2MB 可不持久化但仍进内存上限管理）。
  - `getCachedContent` 保持同步签名 `string`，只读内存 O(1) 并真更新 LRU 顺序（不重写磁盘）；`getCachedContentAsync(id)` 异步版在内存 miss 时查 IndexedDB 并回填内存。
  - 提供 `clearContentCache()` 清内存 + IndexedDB store + 所有用户分桶（保持原函数签名同步 void 或返回 Promise 均可，调用方兼容）。
  - 敏感保护：E2E（metadata.e2e）或调用方标 `{ sensitive: true }` 时强制 `persist: false`，只进内存 LRU；另加 `evictContentCache(ids?: string[])` 供登出/锁定清理。
- `clipboardLoad.ts` 中 `fetchFullContentDecrypted` 与 E2E 解密路径写缓存时传 `{ persist: !isE2eItem(...) }`；普通明文带 `contentVersion`（用返回 metadata/updatedAt 或当前列表版本计算）防旧缓存污染。

### 2. IndexedDB SWR 查询快照与离线持久层（`services/cache/`）
- 原生 IndexedDB 封装（Promise 化，DB 版本升级 onupgradeneeded 建 objectStore：`kv` 存查询快照与设备快照、`thumbs` 存 Blob 缩略图；按 userId 隔离 key，key 前缀 `u:<userId>:`，匿名期 `u:anon:` 在解析 userId 后按已有 `onAnonScopeResolved` 迁移或仅丢弃匿名快照）。检测 `typeof indexedDB === 'undefined'` 自动降级内存 Map，单测无 IDB 不报错。
- 剪贴板列表快照按查询 key 存 `{ items: 可序列化摘要（不含 blob: URL，不带敏感明文全文）, total, savedAt }`：普通非图片敏感预览可以存预览前 500 字符，但图片不存 base64；上限保留最近 20 个查询 key / 每个 key 最多 200 条摘要。
- `loadClipboardItems` 非 append 调用：
  - 先同步内存 query cache 命中则立刻填 `items`（或列表为空时填）并设置 `loading=false, isRevalidating=true`，不发白屏骨架；无内存快照但有 IndexedDB 快照时先 await 一次带超时的读快照（例如 80ms 内命中就展示），随后后台请求最新数据静默合并。
  - 合并服务端第一页与现有已加载多页：**保留超出第一页的已加载尾部项**（去重、保持原有相对顺序和 selected 状态），新第一页替换前 N 项，确保远端刷新/手动 refresh 不把 150 条收回 50 条；服务端已删除的项由增量/墓碑同步剔除，不能粗暴把旧页永远留在列表里——当总数变小或明确整页 refresh 时裁剪掉确认已不在服务端有效范围内且无本地乐观状态的过期项（实现策略：如果服务端返回 `total < items.length` 则裁剪到 min(maxLoadedWindow, total+乐观项数)；普通合并保留已加载 window 长度并去重，过滤掉当前筛选不匹配的项）。
  - 保留 `items.value` 中匹配 id 的 `selected`、`preview`（图片 blob 可复用时复用）与对象引用；非必要不整行深拷贝，减少 T6 行组件重渲染。
- `isRevalidating` 在后台请求完成（无论成败）后归位；`loading` 只在列表为空且无缓存快照可显示时为 true。失败且已有列表展示时**不要清空列表或把整页切到错误页**（`loadError` 只在列表为空时触发全屏错误态，非空失败仅记录或轻 toast 节流）。

### 3. 请求竞态与 GET 单飞（`api/client.ts` + `clipboardLoad.ts`）
- `api()` GET 请求做在途去重：key = `path + Authorization 用户标识`（注意不同 user/token 不共享；csrf 头不必拼 key），仅当调用方未传 `opts.signal` 时共享同一个 Promise；有外部 signal 时不合并，避免一个调用方 abort 把其它调用方一起取消。
- 实现 signal 合并或请求超时清理，不遗留悬挂 controller。保持 401 刷新、429 退避、幂等 key、CSRF 行为不变。
- `clipboardLoad.ts` 模块级 `activeListController: AbortController | null`：非 append 新加载开始时 abort 上一次非 append 列表请求（append loadMore 独立 controller 不被误杀），传 `{ signal }` 给 api；被 abort 的请求不弹错误 toast、不设置 `loadError`、不干扰新请求 loading 状态。
- `loadMore` 支持服务端 `pagination.nextCursor` 时附加 `&cursor=...`（否则继续原 `page` 逻辑），失败不推进页码/cursor。

### 4. WS 增量合并 `applyRealtimeMessage(data)`
在 `clipboardLoad.ts` 实现并导出（`useClipboard.ts` 暴露）：
- `new_clipboard`：
  - 单条 `data.item` 或批量 `data.items` 规整为内部 ClipItem（抽公共 `normalizeServerItem` 复用列表 mapping 逻辑，映射 `ocrText`、`contentKind`、`contentVersion`）。
  - 判断是否符合当前筛选（activeFilter、view/archive、favorite 分段、高级筛选 device/date、searchQuery 简单文本匹配）：符合才插入顶部（pinned 排序规则一致）；不符合但服务端总数需增加时仅在不冲突情况下更新计数或留给后台对账。批量去重按 id 与现有乐观临时项 preview 去重替换。
  - 插入时保留所有已有项的 `selected` 和已加载尾部长度；图片新条目交给缩略图队列按需加载预览。
  - 返回 `true`。若 payload 只有 id 无内容摘要且无法构造最小项，触发一次 `silent: true` 合并第一页并返回 `true`（或返回 false 让 HomeView 走增强 refresh；优先内部静默合并返回 true 减少调用方复杂度）。
- `clipboard_updated` / `clipboard_favorite`：若带 `item` 则局部 patch 对应项（保留 `selected` 与本地 preview）；若只有 id 无 body，patch 可确定字段或对该 id 静默拉详情（禁止触发整表骨架 refresh）；返回 `true`。
- `clipboard_deleted`：支持 `data.id` / `data.itemId` / `data.ids` / `data.itemIds` 删除对应项并正确减 `totalItems`/`mainTotalItems`（不重复减，删除前确认该项原在列表）；同时释放其缩略图 blob URL。找不到 id 信息时静默对账首页返回 `true`。
- 现有 `syncDeletions` 保持可用；WS `registered` 重连对账在 HomeView 中由 T4 改为调用静默合并（见 T4 票：T4 会调 `clip.loadClipboardItems({ silent: true })`）。

### 5. 缩略图缓存与图片加载重构
- 新建 `services/cache/thumbnailCache.ts`：
  - 内存 Map<ObjectURL + 引用信息> LRU 上限 80 个；持久化 IndexedDB `thumbs` store 存 Blob（key = `${userId}:${itemId}:${contentVersion || 'v1'}:${w}`），总 Blob 大小上限约 150MB，超出按最后使用时间淘汰。
  - API：`getThumbnailObjectUrl(item: {id, contentVersion?}, width?: number): Promise<string>`，内部调用 `apiBlob('GET', '/api/media/' + id + '/preview?w=' + w)`，转 Blob → `URL.createObjectURL`；同 key 并发请求合并（in-flight Map）。提供 `releaseThumbnail(id, url)` / `pruneThumbnails(keepIds)` 清理不再使用的 URL。
- 重写 `loadImagesFromQueue`：
  - 并发上限 4（不要一次性 6 个一批互相阻塞，改成真正的 worker pool 或 `Promise` worker 循环，空位立即补下一个）。
  - 只请求缩略图 preview（不再先 `GET /api/clipboard/:id` 和 `/download` 原图）；只有 E2E 图片（`isE2eItem` 或 metadata 指示）且没有普通 preview 时才走按需解密路径，普通图片直接 preview。若 `/preview?w=...` 因旧后端返回原缩略图也照常渲染；preview 失败可退一次不带 w 的 `/preview`，仍失败显示类型占位图标，**绝不下载全尺寸 `/download` 当行内缩略图**。
  - `cacheContent` 禁止把图片 base64 或 dataURL 写 localStorage（现在明确拒了，继续保持）；dataUrl 明文图片如来自 E2E 解密也只存内存 ObjectURL。
  - 刷新后已存在 blob: preview 的项不重复请求；替换 preview 时用 `setItemPreview` / ObjectURL 池安全释放旧 blob。
- `useClipboard.ts` 中用户主动 `copyItem` 复制图片仍需清晰原图，保留现有 `/download` 原图复制链路（这是正确场景），但走一次性缓存 Promise 防双击连点重复下载。

### 6. 内容类型派生与清理
- `utils/clipboardContent.ts`：
  - `detectContentKind(item: { type: string; content?: string; preview?: string }): ...`：file/image 优先；纯 http(s) URL → link；匹配 `#RGB/#RRGGBB/rgba?/hsla?` 整串 → color；`detectContentType` 为 code 或简单代码特征 → code；其余 text。
  - 在 `clipboardLoad.ts` 与 `useClipboard` 本地乐观新增条目时统一填充 `contentKind` 与 `ocrText`。
- 登出 `resetClipboardState()` 同步清空内存查询快照引用、`isRevalidating=false`（`userDataCleanup.ts` 不在你范围内，确保现有 `clearContentCache()` 已被它调用即可彻底清干净）。

## 测试要求
- 新建 Vitest 文件（环境参考现有 `src/desktop/src/components/fx/__tests__` 与 vitest.config，mock `api`/`apiBlob` 使用 `vi.mock`）：
  1. 内容缓存：同一实例多次读取走内存（可断言不重复 `localStorage.getItem` 解析大 JSON 或 IndexedDB 调用）、>5000 字全文不截断、sensitive/E2E 不写持久层、`clearContentCache` 清空。
  2. 增量合并：预置 100 条 items 并勾选其中 2 条，收到新 WS item 后仍为 101 条（不被截回 50）、原勾选保留、新条目置顶；删除事件移除目标且扣一次总数；favorite 更新局部生效。
  3. SWR 合并：第一页 refresh 保留已加载的后续页条目且更新首条内容；选中态不被重置。
  4. 富分类：color/link/code/image/file/ocr 高亮分片正确，XSS 文本只作为字符串返回。
- 运行 `npx vitest run <你新增的测试路径>` 与 `npx vue-tsc --noEmit`（并行期如有别人文件报错请列出，保证自己文件 0 error）。
