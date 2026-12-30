# T2 — 移动端缓存修复、丝滑动效与富内容卡片

## 独占写范围
- `src/mobile/lib/**`
- `src/mobile/test/**`（只新增本票测试文件，或修改确实因你行为变更而失败的测试）
- 唯一例外：可在 `src/mobile/pubspec.yaml` 中把已存在于 `pubspec.lock` 的传递依赖 `flutter_cache_manager`（先查 lock 中 version 与 constraint）声明为直接依赖，用于 `DefaultCacheManager().emptyCache()`；不得升级其它依赖或执行 `flutter pub upgrade`。改后运行 `flutter pub get`（cwd `src/mobile`）。

严禁改 `src/desktop`、`src/server`，严禁改根配置，严禁 adb 安装或重启 Docker（主会话统一集成验收）。

## 必做项

### A. 缓存正确性（P0）
1. `lib/services/cache_service.dart`：
   - 所有内存 key、磁盘文件 key 使用 `_scopedKey(key)`。`_memoryCache` 内存 Map 键用 scoped key；磁盘文件名改为 SHA-256(`scopedKey`) + `.cache`（`crypto` 已在 pubspec），原 key 存在 JSON item 内。`_cleanupUnscopedCache` 升级兼容清理旧版非哈希明文文件名缓存，避免旧脏缓存残留。
   - 避免每次写入都全目录 `list + stat`：维护 `_diskBytes` 与内存文件大小索引（初始化时统计一次），超过阈值或每 N 次写入后异步校准；淘汰按文件 mtime 批量删除直到腾出目标空间。
   - `clear()` 清空当前用户或全部磁盘缓存语义要清晰：提供 `clearCurrentUser()`（按当前 user scope 前缀清理该用户文件）与原有 `clear()`；`setUserScope` 切号清空内存 Map 不变。
2. `lib/screens/settings_screen.dart` `_clearCache`：
   - 除 `provider.clearCache()` 与 `PaintingBinding...imageCache.clear` 外，必须 `await CacheService.instance.clearCurrentUser()`（或 clear）并 `await DefaultCacheManager().emptyCache()`；清理状态条/Loading 用带超时的 try/finally，成功后再提示。
3. `lib/services/api_service.dart`：
   - 所有写操作（favorite/delete/create/update/tags/archive/pin/expiry 等，先搜全文件所有 http.put/post/delete）成功后使 `clipboard_list*` 前缀缓存失效（可在 `CacheService` 增加 `removeWhere(bool Function(String key) predicate)`，同时按内存 key 匹配和持久化 manifest/index 删除磁盘文件；实现简单可靠优先，不要为性能把正确性丢了）。登出清理沿用 `session_cleanup.dart`。
   - `getClipboardItems` 默认行为仍可用缓存，但加可选参数让 provider 刷新传入 forceRefresh。
4. `lib/providers/clipboard_provider.dart`：
   - `refresh({bool forceRefresh = true})` 下拉刷新默认强制网络；首次启动 `HomeScreen` 调 `loadItems(refresh: true)` 可默认 forceRefresh true 或先 SWR：如果磁盘缓存先同步/快速展示再后台刷新，不阻塞首屏。实现简单可靠方案：page 1 无筛选场景支持 SWR——先读缓存立即 emit 非 loading 数据，再发网络请求替换（forceRefresh=false 且非下拉时）；下拉永远 forceRefresh=true。
   - 增加 `_requestGeneration`：搜索/筛选/刷新改变时递增；`_fetchPage` 捕获本次 gen，响应回来后若 gen 已过期则丢弃结果（不覆盖 `_items`、不提前把别人设置的 `_isLoading` 置 false）。`finally` 仅在本次仍是最新请求时清 loading。
   - 收藏、删除、置顶、归档、标签、过期操作本地更新后同步失效/更新 `CacheService` 内对应缓存，避免切筛选回来 2 分钟旧状态。
5. 缩略图 token：`TokenStore` 先读 `lib/services/token_store.dart`，若它每次 secure storage 异步读取，则在其内部增加进程内缓存（登录写入/刷新/登出清除时同步更新；未加载时可异步加载一次共享 Future），让 `ClipboardCard` 无 token 时不白闪图标占位；`CachedNetworkImage` 加稳定 `ValueKey(item.id)`（或图片版本）和现有 `memCacheWidth`。
6. `DevicesTab`（在 `lib/screens/home_screen.dart`）：删除 `_onScroll` 到底部重复 `loadDevices(forceRefresh: true)` 的逻辑与无用 controller listener（可保留普通 RefreshIndicator 和首次加载）。

### B. 移动端动效统一与丝滑
1. `lib/router/app_router.dart` `buildObsidianTransitionPage`：450ms 太长，改为 260ms 入、200ms 出，`AppMotionV2.emphasized` 曲线，`Offset(0.04, 0)` + fade；reduced motion（`MediaQuery.disableAnimationsOf(context)`）时改为纯 FadeTransition 180ms。
2. 底部 Tab 切换丝滑且保留 `IndexedStack` 分支状态：
   - 不改 `StatefulShellRoute.indexedStack` 分支保活机制；在 `HomeScreen` 对 `widget.navigationShell` 外层包一个轻量过渡容器：切分支时以 200ms `FadeTransition` + 微小 `SlideTransition` 过渡当前视图（使用 `TweenAnimationBuilder` 或短暂 animation controller，不通过替换 key 销毁分支树）。再次点击同 tab 不播切换动画。
   - AppBar 标题用 `AnimatedSwitcher`（200ms fade + 4px 位移）切换；设置 tab 进出 AppBar 用布局平滑过渡或保持高度一致避免跳动。
   - 进入“设置”自带 Scaffold 与 shell 外层样式统一，避免双标题跳变（检查现有逻辑）。
3. 详情跳转：`clipboard_screen.dart` `_openDetail` 不再裸用 `MaterialPageRoute`，改用项目一致的 260ms fade+slide `PageRouteBuilder`（reduced motion 时仅 fade），保证与 go_router 页面手感一致。
4. 新内容浮条与卡片入场：
   - `clipboard_screen.dart` 的“有 N 条新内容”浮条用 `AnimatedSwitcher` / `AnimatedSlide` + `AnimatedOpacity`（200ms）进出场，不直接 `if` 生硬出现/消失。
   - 新到达或刷新插入列表项做轻量一次性入场（可用 TweenAnimationBuilder 首帧 220ms fade+translateY 6px，**只在新 item 第一次 build 时播**，tab 切回不反复播；实现 Stateful 小包装器记录 `Set` 已见 id 于屏幕 State 内，滚动回收重建也不重播）。
5. `lib/widgets/common/swipe_action_row.dart`、`app_card.dart`：阅读现有实现，滑动松手回弹用 `AppMotionV2.spring`（弹簧曲线/物理模拟）替换生硬线性归位；按压 `AnimatedScale` 保持 120–150ms。所有动画尊重 `MediaQuery.disableAnimationsOf(context)`。
6. 删除 `lib/utils/animations.dart` 中的 `withOpacity` deprecated 警告或将其重构为封装良好的 `AppMotion` 工具并真正被上述新组件复用（至少 2 处实际引用），不要留零引用死代码。

### C. 富卡片与功能细节
1. `ClipboardCard`（`lib/widgets/clipboard_card.dart`）：
   - 颜色识别：当文本是 `#RGB/#RRGGBB/rgb()/hsl()` 时，44dp leading 改成真实色票色块（白字/深字自动按亮度对比），预览下方加一行格式胶囊（HEX/RGB/HSL，点击切换预览色值，长按或点复制色值走现有复制回调）。纯转换函数放 `lib/utils/color_format.dart` 便于单测。
   - 链接卡片：当 `contentType` 为 link 或纯 URL 时，展示更清晰的域名 + 路径层级排版（domain 加粗，path 次要色）和打开链接小图标按钮（用项目已有 url_launcher 或 open_filex/详情跳转方式；先查项目现有打开网页 helper，别新加依赖）。
   - OCR 命中展示：若 `item.ocrText` 非空，图片卡片在预览下显示一行小字“图内文字：…”并支持点击复制 OCR 文本；若 `provider.searchQuery` 命中 `ocrText` 而非正文，用 `TextSpan` 分片 `<TextStyle>` 高亮搜索词（大小写不敏感），不使用 HTML。
   - 验证码/密码过期提醒：若 `expiresAt` 在未来 10 分钟内，卡片右上角或 meta 行显示倒计时文本/细进度环（`CircularProgressIndicator` 小尺寸），不每秒全列表重建（可只在可见卡片用 1s timer 或分钟级文本，dispose 取消 timer）。
2. 隐私面纱快捷开关：在剪贴板展开态 SliverAppBar 右侧或 AppBar actions 增加眼睛图标按钮（仅视觉防窥，不改数据），切换 provider/本地 ValueNotifier 使卡片正文 `ImageFiltered` 或 `BackdropFilter` 柔焦（`sigmaX/sigmaY: 6` 过渡，性能差时直接 opacity 0.25 + 隐藏文本遮罩，低端手机不卡），快捷键按钮状态明确。

## 测试与验证
- 新增 `src/mobile/test/ux_modernization_test.dart`：纯 Dart/Flutter widget 测试覆盖 `color_format`（HEX/RGB/HSL 往返与非法输入）、缓存 key 哈希/用户隔离（若 CacheService 单例难测，抽出纯函数 `buildScopedCacheKey` / `cacheFileNameForKey` 并测试）、`ClipboardCard` 富类型渲染与点击切换格式（mock TokenStore/网络避免真实请求）。
- 运行 `flutter analyze` 只检查你改动/新增的文件列表（如 `dart analyze lib/services/cache_service.dart ...`）或 `flutter test test/ux_modernization_test.dart`，把真实输出写进报告。若全项目历史 lint 导致 `flutter analyze` 非零，注明你新增文件是否 0 error。
