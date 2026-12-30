import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import '../models/clipboard_item.dart';
import '../services/api_service.dart';
import '../services/app_exception.dart';
import '../services/cache_service.dart';
import '../services/e2e_crypto.dart';
import '../services/item_actions_api_service.dart';
import '../services/search_history_api_service.dart';
import '../services/token_store.dart';
import '../utils/performance.dart';

/// 剪贴板数据层（T1.1）
///
/// 供 Wave 2 UI 使用的能力：
/// - 列表加载：[loadItems]（兼容旧签名）/ [refresh] / [loadMore]，分页基于服务端 pagination
/// - 搜索/筛选：[searchQuery] / [contentTypeFilter] / [favoritesOnly] +
///   [setSearchQuery] / [setContentTypeFilter] / [setFavoritesOnly]（切换即重置分页并重拉）
/// - WS 新条目过滤（F2）：与当前 [contentTypeFilter] 不匹配的新条目不插入列表，
///   累计到 [pendingNewCount]（「有 N 条新内容」浮条数据源），点击浮条后经
///   [clearPendingNewCount] 清零并 [refresh] 重拉
/// - 收藏：[toggleFavorite]（PUT /api/clipboard/:id/favorite，以服务端返回状态回写）
/// - 全量内容：[resolveCopyText]（预览疑似截断时经内容接口拉取完整内容并回填缓存）
/// - 实时同步：handleNewItem / handleBatchUpdate / handleDeletedItem /
///   handleBatchDeleted / handleFavoriteChanged（WS 回调接线，签名不变）
/// - 搜索历史（C2）：[setSearchQuery] 成功后自动记录（去重防抖词），
///   [searchHistory] / [loadSearchHistory] / [clearSearchHistory] 供浮层使用
/// - 高级筛选（C2/G5）：[filterDateRange]（today/week/month/custom，custom 档
///   配 [filterCustomFrom] / [filterCustomTo]）/ [filterDeviceId]（[applyFilters] /
///   [resetAdvancedFilters]），应用即重置分页重拉；[activeFilterCount] 供徽标
/// - E2E 接收解密（B10，协议 docs/plans/e2e-protocol.md）：WS 新条目
///   ([handleNewItem]) 与分页拉取 ([_fetchPage]) 对 metadata.e2e 条目先经
///   E2eCrypto 解密再入列表（成功明文 / 失败 '[E2E]' 占位）；复制
///   ([resolveCopyText]) 只出解密明文，解不出返回空串由 UI 提示，绝不写密文
class ClipboardProvider extends ChangeNotifier {
  final ApiService _api = ApiService();
  final SearchHistoryApiService _searchHistoryApi = SearchHistoryApiService();
  final ItemActionsApiService _itemActions = ItemActionsApiService();

  List<ClipboardItem> _items = [];
  bool _isLoading = false;
  bool _isRevalidating = false;
  int _requestGeneration = 0;
  final Set<Object> _loadingTokens = <Object>{};

  /// 隐私面纱（仅视觉防窥，不持久化开启状态）
  static final ValueNotifier<bool> privacyVeilListenable =
      ValueNotifier<bool>(false);

  static void togglePrivacyVeil() {
    privacyVeilListenable.value = !privacyVeilListenable.value;
  }

  /// 最近一次失败的原始错误对象（AppException / 其他 Exception），
  /// UI 层经 friendlyError 映射 l10n 文案后展示（A3 解耦）
  Object? _error;
  int _page = 1;
  bool _hasMore = true;
  int _totalItems = 0;

  // 搜索 / 筛选状态（切换后从第 1 页重拉）
  String? _searchQuery;
  String? _contentTypeFilter;
  bool _favoritesOnly = false;

  // C2 高级筛选：时间范围（null = 全部时间）与来源设备（null = 全部设备）
  String? _filterDateRange;
  String? _filterDeviceId;

  // G5 自定义时间范围：仅 _filterDateRange == kDateRangeCustom 时参与查询，
  // dateFrom = 起始日 00:00、dateTo = 结束日 23:59:59.999（本地时区换算 UTC）
  DateTime? _filterCustomFrom;
  DateTime? _filterCustomTo;

  // C3 归档视图（filterArchived 开关）：true = 仅看已归档（后端 view=archive），
  // false = 默认视图（后端排除已归档，无「混合展示」参数）
  bool _archiveView = false;

  // C2 搜索历史：本地镜像（≤[kSearchHistoryLimit] 条），聚焦浮层直接读
  static const int kSearchHistoryLimit = 10;
  List<SearchHistoryItem> _searchHistory = const <SearchHistoryItem>[];

  /// 最近一次成功记录到服务端的搜索词（连续重复搜索不重复记录）
  String? _lastRecordedQuery;

  // F2：WS 到达但与当前类型筛选不匹配、暂未插入列表的新条目数
  int _pendingNewCount = 0;

  // 节流器：限制 notifyListeners() 调用频率
  final Throttler _notifyThrottler = Throttler(interval: const Duration(milliseconds: 100));

  // G3：过期过滤的假空态保护——整页被过滤清空时自动续拉的最大页数
  // （上限防环：服务端分页异常/时钟偏差下不无限请求）
  static const int _kMaxExpiredSkipPages = 5;

  // ---------------------------------------------------------------------------
  // E2E 接收解密（B10，协议契约 docs/plans/e2e-protocol.md §2/§3）
  //
  // 判定：metadata.e2e 存在即 E2E 条目（服务端对 E2E 条目 contentPreview 恒
  // 为 '[E2E]' 占位，且列表/WS 广播均不含密文本体 content_encrypted）。
  // 解密 = 拉取 GET /api/clipboard/:id/content 的密文 + metadata.e2e 信封
  // → E2eCrypto.decrypt(envelope + content_encrypted, 本机 deviceId) → utf8。
  // - 成功：明文回填 fullContent/contentPreview（原密文与信封仍留在 metadata，
  //   不改服务端数据）；
  // - 失败（本设备不在 keys / 私钥缺失 / 认证失败 / 网络）：条目内容置 '[E2E]'
  //   占位，绝不把密文当内容展示或复制。
  // ---------------------------------------------------------------------------

  /// E2E 占位串（协议 §2：服务端 content_preview 恒为 '[E2E]'）
  static const String kE2ePlaceholder = '[E2E]';

  /// 明文预览回填长度上限（与服务端列表 contentPreview 的 5000 字符截断对齐）
  static const int _kPreviewMaxChars = 5000;

  /// 单条 E2E 内容拉取/解密超时（内容接口的 http.get 自身无超时参数）
  static const Duration _e2eDecryptTimeout = Duration(seconds: 20);

  /// 本机设备 id 的 secure storage 键。与 AuthProvider._keyDeviceId 同一存储
  /// 约定（AuthProvider 未提供依赖注入入口，此处按同一键只读访问；设备 id
  /// 由设备注册流程写入）。
  static const String _kDeviceIdStorageKey = 'auth_device_id';

  static const FlutterSecureStorage _deviceIdStorage = FlutterSecureStorage();

  /// 本机设备 id 进程内缓存（每条 E2E 解密都要用，避免反复读安全存储）
  String? _cachedDeviceId;

  /// 已解密明文缓存：itemId → 明文。列表刷新/复制/详情复用，不重复拉取解密。
  final Map<String, String> _e2ePlaintextCache = <String, String>{};

  /// 条目是否 E2E 加密（协议 §2 判定规则：metadata.e2e 存在；与桌面端
  /// isE2eItem 同口径。明文存量条目的 e2eLegacy 标记不算）。
  static bool _isE2eItem(ClipboardItem item) => item.metadata['e2e'] != null;

  /// 解析本机设备 id（内存 → secure storage；与 AuthProvider 同一存储键）。
  /// 未注册设备 / 读取失败返回 null（调用方按占位态处理）。
  Future<String?> _resolveMyDeviceId() async {
    final cached = _cachedDeviceId;
    if (cached != null && cached.isNotEmpty) {
      return cached;
    }
    try {
      final stored = await _deviceIdStorage.read(key: _kDeviceIdStorageKey);
      if (stored != null && stored.isNotEmpty) {
        _cachedDeviceId = stored;
        return stored;
      }
    } on Object catch (e) {
      debugPrint('[ClipboardProvider] e2e: read local device id failed: $e');
    }
    return null;
  }

  /// 拉取密文并解密 E2E 条目 → 明文。
  ///
  /// 返回 null 的情形（调用方一律按占位态处理，不得把密文当内容使用）：
  /// - metadata.e2e 缺失/畸形；
  /// - 本机设备 id 不可得（未注册成功）；
  /// - 内容接口失败/超时/返回空；
  /// - [E2eCryptoException]（含本设备不在信封 keys 列表、私钥缺失、认证失败）。
  Future<String?> _decryptE2eItem(ClipboardItem item) async {
    final cached = _e2ePlaintextCache[item.id];
    if (cached != null) {
      return cached;
    }

    final dynamic envelopeRaw = item.metadata['e2e'];
    final Map<dynamic, dynamic> envelope;
    if (envelopeRaw is Map) {
      envelope = envelopeRaw;
    } else if (envelopeRaw is String && envelopeRaw.isNotEmpty) {
      // 兼容 metadata 双重 JSON 编码的边缘数据
      try {
        final decoded = jsonDecode(envelopeRaw);
        if (decoded is! Map) {
          return null;
        }
        envelope = decoded;
      } on Object catch (_) {
        return null;
      }
    } else {
      return null;
    }

    final myDeviceId = await _resolveMyDeviceId();
    if (myDeviceId == null) {
      debugPrint(
          '[ClipboardProvider] e2e: no local device id, placeholder for ${item.id}');
      return null;
    }

    try {
      // 列表与 WS 广播载荷均不含密文本体（content_encrypted 列），必须拉内容接口
      final token = await _resolveToken();
      final ciphertext = await _api
          .getItemContent(token, item.id)
          .timeout(_e2eDecryptTimeout);
      if (ciphertext == null || ciphertext.isEmpty) {
        debugPrint('[ClipboardProvider] e2e: empty ciphertext for ${item.id}');
        return null;
      }

      // 完整信封 = metadata.e2e（v/alg/epk/iv/keys）+ 密文本体。
      // e2eDecrypt 按 ciphertext / ciphertextB64 / content_encrypted 之一取密文，
      // 这里以协议列名 content_encrypted 注入。
      final combined = Map<dynamic, dynamic>.from(envelope);
      combined['content_encrypted'] = ciphertext;
      final plainBytes = await E2eCrypto.instance
          .decrypt(combined, myDeviceId)
          .timeout(_e2eDecryptTimeout);
      final plain = utf8.decode(plainBytes, allowMalformed: true);
      _e2ePlaintextCache[item.id] = plain;
      return plain;
    } on E2eCryptoException catch (e) {
      // 本设备不在 keys / 私钥缺失 / 认证失败 → 占位态。
      // 同时失效设备 id 缓存：设备重注册后下次尝试用新 id 重读存储。
      _cachedDeviceId = null;
      debugPrint('[ClipboardProvider] e2e: decrypt failed (placeholder) '
          'for ${item.id}: $e');
      return null;
    } on Exception catch (e) {
      debugPrint('[ClipboardProvider] e2e: fetch/decrypt error for '
          '${item.id}: $e');
      return null;
    } on Object catch (e) {
      // 非 Exception 的异步错误同样不允许炸掉列表/复制链路
      debugPrint('[ClipboardProvider] e2e: unexpected error for ${item.id}: $e');
      return null;
    }
  }

  /// 解密成功 → 明文回填条目：fullContent = 全量明文；文本类 contentPreview =
  /// 明文预览（卡片预览列的数据源）；图片条目明文为 dataUrl，预览置空让卡片
  /// 回退「（图片）」占位标签（列表缩略图走 /api/media/:id/preview，E2E 条目
  /// 无媒体文件必 404，见报告的图片链路说明）。metadata（含密文信封）原样保留。
  ClipboardItem _withE2ePlaintext(ClipboardItem item, String plain) {
    if (item.isImage) {
      return item.copyWith(fullContent: plain, contentPreview: '');
    }
    final preview = plain.length > _kPreviewMaxChars
        ? plain.substring(0, _kPreviewMaxChars)
        : plain;
    return item.copyWith(fullContent: plain, contentPreview: preview);
  }

  /// 解密失败 → 占位态：fullContent 同步置 '[E2E]'。除卡片预览外，详情页
  /// （screens，B10 不可改）在 hasFullContent 时直接展示 fullContent——置占位
  /// 可防止其回退去内容接口把密文当正文展示。
  ClipboardItem _withE2ePlaceholder(ClipboardItem item) =>
      item.copyWith(fullContent: kE2ePlaceholder);

  /// 页内条目后处理：G3 过期过滤 + B10 页内 E2E 条目解密（成功明文回填 /
  /// 失败 '[E2E]' 占位）。单条解密失败只影响该条，不拖垮整页。
  Future<List<ClipboardItem>> _preparePageItems(List<ClipboardItem> raw) async {
    final visible = _filterExpired(raw);
    final e2eItems = visible.where(_isE2eItem).toList();
    if (e2eItems.isEmpty) {
      return visible;
    }
    final resolved = await Future.wait(e2eItems.map((item) async {
      final plain = await _decryptE2eItem(item);
      return plain != null
          ? _withE2ePlaintext(item, plain)
          : _withE2ePlaceholder(item);
    }));
    final byId = <String, ClipboardItem>{
      for (final ClipboardItem r in resolved) r.id: r,
    };
    return <ClipboardItem>[for (final item in visible) byId[item.id] ?? item];
  }

  List<ClipboardItem> get items => _items;
  bool get isLoading => _isLoading;
  bool get isRevalidating => _isRevalidating;
  Object? get error => _error;
  bool get hasMore => _hasMore;

  /// 服务端报告的当前筛选条件下的总数（pagination.total）
  int get totalItems => _totalItems;

  /// 当前搜索关键字（null/空 = 无搜索）
  String? get searchQuery => _searchQuery;

  /// 当前类型筛选：null/空 = 全部；'text' / 'link' / 'image' / 'file' / 'code'
  String? get contentTypeFilter => _contentTypeFilter;

  /// 是否只看收藏
  bool get favoritesOnly => _favoritesOnly;

  /// 当前搜索历史（最近搜索在前，本地镜像 ≤[kSearchHistoryLimit] 条）
  List<SearchHistoryItem> get searchHistory => _searchHistory;

  /// 时间范围筛选：null = 全部时间；'today' / 'week' / 'month' / 'custom'
  /// （FilterPanel 单选）
  String? get filterDateRange => _filterDateRange;

  /// 自定义时间范围起止（G5，仅 [kDateRangeCustom] 档生效；FilterPanel 回显用）
  DateTime? get filterCustomFrom => _filterCustomFrom;
  DateTime? get filterCustomTo => _filterCustomTo;

  /// 来源设备筛选：null = 全部设备（FilterPanel 单选，设备列表复用 DeviceProvider）
  String? get filterDeviceId => _filterDeviceId;

  /// 归档视图（C3 FilterPanel「已归档」开关）：true = 仅看已归档条目
  bool get archiveView => _archiveView;

  /// 已激活的高级筛选数（时间范围 / 来源设备 / 仅收藏 / 归档视图各计 1），
  /// 供筛选入口徽标 activeFilters{count} 展示。
  int get activeFilterCount =>
      (_filterDateRange != null ? 1 : 0) +
      (_filterDeviceId != null ? 1 : 0) +
      (_favoritesOnly ? 1 : 0) +
      (_archiveView ? 1 : 0);

  /// WS 到达、但与当前类型筛选不匹配而未插入列表的新条目数（F2）。
  ///
  /// >0 时 UI 显示「有 N 条新内容」浮条；任何第 1 页成功刷新
  /// （下拉刷新 / 切换筛选 / 清除筛选，服务端已按当前筛选重同步）后清零。
  int get pendingNewCount => _pendingNewCount;

  /// 清零 [pendingNewCount]（浮条点击时调用，随后应 [refresh] 重拉列表）。
  void clearPendingNewCount() {
    if (_pendingNewCount == 0) return;
    _pendingNewCount = 0;
    notifyListeners();
  }

  // ---------------------------------------------------------------------------
  // 列表加载（分页）
  // ---------------------------------------------------------------------------

  /// 兼容旧签名：home_screen 调用 `loadItems(token, refresh: true)` 与 `loadItems(token)`。
  Future<void> loadItems(String token,
      {bool refresh = false, bool forceRefresh = false}) async {
    if (refresh) {
      await _fetchPage(
        token: token,
        page: 1,
        isRefresh: true,
        forceRefresh: forceRefresh,
        swr: !forceRefresh,
      );
    } else {
      await _loadMoreWithToken(token, forceRefresh: forceRefresh);
    }
  }

  /// 按当前搜索/筛选状态刷新第 1 页；下拉刷新默认强制联网（forceRefresh=true）。
  Future<void> refresh({bool forceRefresh = true}) async {
    final token = await _resolveToken();
    if (token == null) return;
    await _fetchPage(
      token: token,
      page: 1,
      isRefresh: true,
      forceRefresh: forceRefresh,
      swr: false,
    );
  }

  Future<void> _loadMoreWithToken(String token, {bool forceRefresh = false}) async {
    if (!_hasMore || _isLoading || _isRevalidating) return;
    await _fetchPage(
      token: token,
      page: _page,
      isRefresh: false,
      forceRefresh: forceRefresh,
      swr: false,
    );
  }

  /// 拉取一页；带 generation 防竞态与加载 token 计数，支持第 1 页 SWR。
  Future<bool> _fetchPage({
    required String token,
    required int page,
    required bool isRefresh,
    bool forceRefresh = false,
    bool swr = false,
  }) async {
    final int gen = isRefresh ? ++_requestGeneration : _requestGeneration;
    final loadToken = Object();
    _loadingTokens.add(loadToken);
    _isLoading = true;
    _error = null;

    // 捕获本次请求筛选快照，避免在途期间筛选字段被修改污染后续续拉/缓存键
    final String? contentType = _contentTypeFilter;
    final String? search = _searchQuery;
    final bool? favorites = _favoritesOnly ? true : null;
    final String? deviceId = _filterDeviceId;
    final String? dateFrom = _resolveDateFrom();
    final String? dateTo = _resolveDateTo();
    final String? view = _archiveView ? 'archive' : null;
    final cacheKey = ApiService.clipboardListCacheKey(
      page: page,
      contentType: contentType,
      search: search,
      favorites: favorites,
      deviceId: deviceId,
      dateFrom: dateFrom,
      dateTo: dateTo,
      view: view,
    );

    bool showedSnapshot = false;
    if (isRefresh && page == 1 && swr && !forceRefresh) {
      final cachedMap = await CacheService.instance
          .get<Map<String, dynamic>>(cacheKey);
      if (gen != _requestGeneration) {
        _loadingTokens.remove(loadToken);
        return false;
      }
      if (cachedMap != null && cachedMap.isNotEmpty) {
        final cachedPage = ClipboardPage.fromJson(cachedMap);
        final prepared = await _preparePageItems(cachedPage.items);
        if (gen != _requestGeneration) {
          _loadingTokens.remove(loadToken);
          return false;
        }
        if (prepared.isNotEmpty) {
          _items = prepared;
          _totalItems = cachedPage.total;
          _hasMore = cachedPage.hasMore;
          _page = 2;
          showedSnapshot = true;
          // SWR 命中：立即展示非 loading 数据，后台校验只置 isRevalidating
          _isLoading = false;
          _isRevalidating = true;
          notifyListeners();
        }
      }
    }

    if (!showedSnapshot) {
      notifyListeners();
    }

    try {
      final bool bypassCache = forceRefresh || showedSnapshot;
      Future<ClipboardPage> fetchPage(int p) => _api.getClipboardItems(
            token,
            page: p,
            contentType: contentType,
            search: search,
            favorites: favorites,
            deviceId: deviceId,
            dateFrom: dateFrom,
            dateTo: dateTo,
            view: view,
            forceRefresh: bypassCache,
          );

      ClipboardPage result = await fetchPage(page);
      if (gen != _requestGeneration) return false;
      // B10：页内条目后处理 = G3 过期过滤 + E2E 条目解密（明文回填/占位）
      List<ClipboardItem> newItems = await _preparePageItems(result.items);
      if (gen != _requestGeneration) return false;

      // 假空态保护：本页可见条目为 0 且还有下一页 → 自动续拉一页
      int fetchedPage = page;
      int skippedPages = 0;
      while (newItems.isEmpty &&
          result.hasMore &&
          skippedPages < _kMaxExpiredSkipPages) {
        skippedPages++;
        fetchedPage = page + skippedPages;
        result = await fetchPage(fetchedPage);
        if (gen != _requestGeneration) return false;
        newItems = await _preparePageItems(result.items);
        if (gen != _requestGeneration) return false;
      }

      if (isRefresh) {
        _items = newItems;
      } else {
        // 追加去重：WS 实时插入的条目可能与分页返回重复
        final existingIds = _items.map((e) => e.id).toSet();
        _items.addAll(newItems.where((e) => !existingIds.contains(e.id)));
      }

      _totalItems = result.total;
      _hasMore = result.hasMore;
      // 只在成功时推进页码：失败保留页码，重试拿到的是同一页；
      // 自动续拉后推进到实际取到的最后一页的下一页
      _page = fetchedPage + 1;

      // 第 1 页刷新成功 = 服务端已按当前筛选重同步，被筛选挡住的新条目
      // 要么已进入本页、要么已被用户主动放弃（F2 浮条清零）
      if (isRefresh && page == 1 && _pendingNewCount != 0) {
        _pendingNewCount = 0;
      }

      notifyListeners();
      return true;
    } on Exception catch (e) {
      if (gen != _requestGeneration) return false;
      _error = e;
      notifyListeners();
      return false;
    } finally {
      final bool wasLoading = _isLoading;
      _loadingTokens.remove(loadToken);
      _isLoading = _loadingTokens.isNotEmpty;
      if (gen == _requestGeneration) {
        _isRevalidating = false;
      }
      if (gen == _requestGeneration || wasLoading != _isLoading) {
        notifyListeners();
      }
    }
  }

  /// G3：过滤已过期条目（expiresAt 非空且早于当前时刻，与
  /// [ClipboardItem.isExpired] 判定一致；刷新前列表已展示的过期条目
  /// 维持「已过期」徽标展示，刷新/分页时被过滤）。
  List<ClipboardItem> _filterExpired(List<ClipboardItem> items) =>
      items.where((ClipboardItem item) => !item.isExpired).toList();

  /// 时间范围筛选 → `dateFrom` 请求参数（本地时区 [DateTime.now] 计算；
  /// `dateTo` 不传 = 至今，对齐后端 GET /api/clipboard 的 `new Date(dateFrom)` 解析）。
  String? _resolveDateFrom() {
    final DateTime now = DateTime.now();
    switch (_filterDateRange) {
      case kDateRangeToday:
        return DateTime(now.year, now.month, now.day).toUtc().toIso8601String();
      case kDateRangeWeek:
        return now.subtract(const Duration(days: 7)).toUtc().toIso8601String();
      case kDateRangeMonth:
        return now.subtract(const Duration(days: 30)).toUtc().toIso8601String();
      case kDateRangeCustom:
        final DateTime? from = _filterCustomFrom;
        return from == null
            ? null
            : DateTime(from.year, from.month, from.day).toUtc().toIso8601String();
      default:
        return null;
    }
  }

  /// 自定义时间范围 → `dateTo` 请求参数（G5）：结束日 23:59:59.999 本地时间
  /// （含当天全部时刻）；非 custom 档恒为 null（= 至今，与预设档语义一致）。
  String? _resolveDateTo() {
    if (_filterDateRange != kDateRangeCustom) {
      return null;
    }
    final DateTime? to = _filterCustomTo;
    if (to == null) {
      return null;
    }
    return DateTime(to.year, to.month, to.day, 23, 59, 59, 999)
        .toUtc()
        .toIso8601String();
  }

  // ---------------------------------------------------------------------------
  // 搜索 / 筛选（Wave 2 UI 数据层；防抖由 UI 层负责）
  // ---------------------------------------------------------------------------

  // 时间范围筛选值（FilterPanel 单选；与 l10n filterToday/Week/Month/Custom 对应）
  static const String kDateRangeToday = 'today';
  static const String kDateRangeWeek = 'week';
  static const String kDateRangeMonth = 'month';

  /// G5 自定义时间范围档（起止日期经 [applyFilters] 的 customFrom/customTo 传入）
  static const String kDateRangeCustom = 'custom';

  /// 设置搜索关键字并重拉第 1 页；传 null/空串清除搜索。
  ///
  /// C2：防抖触发的那次搜索**成功后**记录搜索历史——非空词、且与上次已记录
  /// 词不同才 POST /api/search-history（记录失败静默，不影响搜索主流程）。
  Future<void> setSearchQuery(String? query) async {
    final next = (query == null || query.trim().isEmpty) ? null : query.trim();
    if (next == _searchQuery) return;
    _searchQuery = next;
    final ok = await _reloadWithCurrentFilters();
    if (ok && next != null && next != _lastRecordedQuery) {
      _lastRecordedQuery = next;
      await _recordSearchQuery(next);
    }
  }

  /// 设置类型筛选并重拉第 1 页；传 null 清除筛选
  Future<void> setContentTypeFilter(String? contentType) async {
    final next = (contentType == null || contentType.isEmpty) ? null : contentType;
    if (next == _contentTypeFilter) return;
    _contentTypeFilter = next;
    await _reloadWithCurrentFilters();
  }

  /// 设置"只看收藏"并重拉第 1 页
  Future<void> setFavoritesOnly(bool value) async {
    if (value == _favoritesOnly) return;
    _favoritesOnly = value;
    await _reloadWithCurrentFilters();
  }

  /// 设置归档视图并重拉第 1 页（C3：true = 仅看已归档，后端 view=archive）
  Future<void> setArchiveView(bool value) async {
    if (value == _archiveView) return;
    _archiveView = value;
    await _reloadWithCurrentFilters();
  }

  /// 应用高级筛选（C2/C3 FilterPanel「应用」； favoritesOnly / archiveView
  /// 传 null = 维持现值）。
  ///
  /// G5：`dateRange` 传 [kDateRangeCustom] 时必须同时传 customFrom + customTo
  /// （起止倒置自动对调；日期缺失则整档回退为「全部时间」，防半选态提交）；
  /// 非自定义档传入的 custom 日期一律忽略清空。
  ///
  /// 任一字段变化即重置分页从第 1 页重拉（与搜索/类型筛选切换同路径）。
  Future<void> applyFilters({
    String? dateRange,
    DateTime? customFrom,
    DateTime? customTo,
    String? deviceId,
    bool? favoritesOnly,
    bool? archiveView,
  }) async {
    final nextDateRange = (dateRange == null || dateRange.isEmpty) ? null : dateRange;
    final nextDeviceId = (deviceId == null || deviceId.isEmpty) ? null : deviceId;
    final nextFavorites = favoritesOnly ?? _favoritesOnly;
    final nextArchiveView = archiveView ?? _archiveView;

    // 解析自定义档：日期齐全才生效（倒置对调），否则回退「全部时间」
    String? effectiveRange = nextDateRange;
    DateTime? nextCustomFrom;
    DateTime? nextCustomTo;
    if (nextDateRange == kDateRangeCustom) {
      if (customFrom != null && customTo != null) {
        final bool ordered = !customFrom.isAfter(customTo);
        nextCustomFrom = ordered ? customFrom : customTo;
        nextCustomTo = ordered ? customTo : customFrom;
      } else {
        effectiveRange = null;
      }
    }

    final bool dateRangeChanged = effectiveRange != _filterDateRange ||
        (effectiveRange == kDateRangeCustom &&
            (!_sameDay(nextCustomFrom, _filterCustomFrom) ||
                !_sameDay(nextCustomTo, _filterCustomTo)));
    if (!dateRangeChanged &&
        nextDeviceId == _filterDeviceId &&
        nextFavorites == _favoritesOnly &&
        nextArchiveView == _archiveView) {
      return;
    }
    _filterDateRange = effectiveRange;
    _filterCustomFrom = nextCustomFrom;
    _filterCustomTo = nextCustomTo;
    _filterDeviceId = nextDeviceId;
    _favoritesOnly = nextFavorites;
    _archiveView = nextArchiveView;
    await _reloadWithCurrentFilters();
  }

  /// 重置高级筛选（C2/C3 FilterPanel「重置」：时间/设备/仅收藏/归档视图全清，
  /// 重拉第 1 页）。
  Future<void> resetAdvancedFilters() async {
    if (_filterDateRange == null &&
        _filterDeviceId == null &&
        !_favoritesOnly &&
        !_archiveView) {
      return;
    }
    _filterDateRange = null;
    _filterCustomFrom = null;
    _filterCustomTo = null;
    _filterDeviceId = null;
    _favoritesOnly = false;
    _archiveView = false;
    await _reloadWithCurrentFilters();
  }

  /// 清空全部搜索/筛选（含 C2 高级筛选与 C3 归档视图）并重拉第 1 页
  Future<void> clearFilters() async {
    if (_searchQuery == null &&
        _contentTypeFilter == null &&
        !_favoritesOnly &&
        _filterDateRange == null &&
        _filterDeviceId == null &&
        !_archiveView) {
      return;
    }
    _searchQuery = null;
    _contentTypeFilter = null;
    _favoritesOnly = false;
    _filterDateRange = null;
    _filterCustomFrom = null;
    _filterCustomTo = null;
    _filterDeviceId = null;
    _archiveView = false;
    await _reloadWithCurrentFilters();
  }

  /// 两个日期是否同一天（年月日比较；G5 自定义档按天粒度，变更判定用）
  static bool _sameDay(DateTime? a, DateTime? b) {
    if (identical(a, b)) return true;
    if (a == null || b == null) return false;
    return a.year == b.year && a.month == b.month && a.day == b.day;
  }

  Future<bool> _reloadWithCurrentFilters() async {
    final token = await _resolveToken();
    if (token == null) {
      _error = const AppException(AppErrorCodes.noToken);
      notifyListeners();
      return false;
    }
    return _fetchPage(
      token: token,
      page: 1,
      isRefresh: true,
      forceRefresh: false,
      swr: true,
    );
  }

  // ---------------------------------------------------------------------------
  // 搜索历史（C2）
  // ---------------------------------------------------------------------------

  /// 拉取搜索历史到本地镜像（搜索栏聚焦浮层展示前调用）；失败静默保留旧数据。
  Future<void> loadSearchHistory() async {
    try {
      final items = await _searchHistoryApi.fetchHistory(limit: kSearchHistoryLimit);
      _searchHistory = items;
      notifyListeners();
    } on Exception catch (_) {
      // 静默失败：浮层沿用旧镜像或空态，不阻塞搜索栏交互
    }
  }

  /// 记录搜索词（fire-and-forget 语义）：成功后乐观顶到本地镜像最前。
  Future<void> _recordSearchQuery(String term) async {
    try {
      await _searchHistoryApi.recordQuery(term);
      final merged = <SearchHistoryItem>[
        SearchHistoryItem.local(term),
        ..._searchHistory.where((SearchHistoryItem e) => e.keyword != term),
      ];
      _searchHistory = merged.length > kSearchHistoryLimit
          ? merged.sublist(0, kSearchHistoryLimit)
          : merged;
      notifyListeners();
    } on Exception catch (_) {
      // 静默失败：历史记录不影响搜索主流程
    }
  }

  /// 清空搜索历史（浮层「清空」按钮）；返回是否成功（SnackBar 用）。
  Future<bool> clearSearchHistory() async {
    try {
      await _searchHistoryApi.clearHistory();
      _searchHistory = const <SearchHistoryItem>[];
      // 服务端已清空：下次搜索重新开始记录
      _lastRecordedQuery = null;
      notifyListeners();
      return true;
    } on Exception catch (_) {
      return false;
    }
  }

  /// 删除单条搜索历史（G4 浮层条目删除按钮）：有服务端 id 走 DELETE /:id，
  /// 本地乐观镜像（空 id）走 ?keyword= 兜底；成功后同步本地镜像并通知
  /// （浮层经 AnimatedBuilder 自动刷新）；失败返回 false（UI 提示用）。
  Future<bool> deleteSearchHistory(SearchHistoryItem item) async {
    if (item.id.isEmpty && item.keyword.isEmpty) {
      return false;
    }
    try {
      await _searchHistoryApi.deleteHistory(
        id: item.id.isNotEmpty ? item.id : null,
        keyword: item.keyword,
      );
      _searchHistory = _searchHistory
          .where((SearchHistoryItem e) =>
              e.id != item.id && e.keyword != item.keyword)
          .toList();
      notifyListeners();
      return true;
    } on Exception catch (_) {
      return false;
    }
  }

  Future<String?> _resolveToken() => TokenStore.getAccessToken();

  // ---------------------------------------------------------------------------
  // 收藏 / 删除
  // ---------------------------------------------------------------------------

  /// 收藏 toggle：以服务端返回的 isFavorite/favoritedAt 权威状态回写本地
  Future<void> toggleFavorite(String? token, String itemId) async {
    try {
      final result = await _api.toggleFavorite(token, itemId);
      unawaited(CacheService.instance.invalidateClipboardLists());
      final index = _items.indexWhere((item) => item.id == itemId);
      if (index != -1) {
        final serverFavorite = result?['isFavorite'];
        _items[index] = _items[index].copyWith(
          isFavorite: serverFavorite is bool ? serverFavorite : !_items[index].isFavorite,
          favoritedAt: _parseDate(result?['favoritedAt']),
        );
        notifyListeners();
      }
    } on Exception catch (e) {
      _error = e;
      notifyListeners();
    }
  }

  Future<void> deleteItem(String? token, String itemId) async {
    try {
      await _api.deleteClipboardItem(token, itemId);
      unawaited(CacheService.instance.invalidateClipboardLists());
      _items.removeWhere((item) => item.id == itemId);
      if (_totalItems > 0) _totalItems--;
      notifyListeners();
    } on Exception catch (e) {
      _error = e;
      notifyListeners();
    }
  }

  // ---------------------------------------------------------------------------
  // 条目动作（C3：置顶 / 过期 / 归档 / 标签；与 ItemActionsApiService 对接）
  // ---------------------------------------------------------------------------

  /// 置顶/取消置顶：乐观更新 + 客户端临时前移（服务端列表本就按
  /// `pinned DESC, created_at DESC` 排序，客户端不持久排序），成功后重拉
  /// 第 1 页取服务端权威顺序；失败回滚并把异常抛给 UI（friendlyError 提示）。
  /// 条目不在当前列表（如详情页跨页动作）时跳过乐观段，仍调用 API。
  Future<void> setPinned(String? token, String itemId, bool pinned) async {
    final int index = _items.indexWhere((item) => item.id == itemId);
    final ClipboardItem? original = index == -1 ? null : _items[index];
    if (original != null) {
      final ClipboardItem updated = original.copyWith(
        metadata: <String, dynamic>{...original.metadata, 'pinned': pinned},
      );
      _items[index] = updated;
      if (pinned) {
        // 置顶 → 列表首位；取消置顶 → 移出置顶块（重拉前的一致性展示）
        _items.removeAt(index);
        _items.insert(0, updated);
      } else {
        _sortPinnedFirst();
      }
      notifyListeners();
    }

    try {
      await _itemActions.setPinned(token, itemId, pinned);
    } on Exception catch (e) {
      if (original != null) {
        _rollbackItem(itemId, original);
      }
      _error = e;
      notifyListeners();
      rethrow;
    }
    // 置顶成功：重拉第 1 页对齐服务端权威顺序（绕过 2 分钟列表缓存）
    await refresh(forceRefresh: true);
  }

  /// 设置/清除过期时间：乐观回写本地徽章，成功以服务端返回的 expiresAt 为准；
  /// 失败回滚并抛出（UI 层 friendlyError 提示）。
  /// 条目不在当前列表时跳过本地段，仍调用 API。
  Future<void> setExpiry(String? token, String itemId, DateTime? expiresAt) async {
    final int index = _items.indexWhere((item) => item.id == itemId);
    final ClipboardItem? original = index == -1 ? null : _items[index];
    if (original != null) {
      _items[index] = (expiresAt == null)
          ? original.withoutExpiry()
          : original.copyWith(expiresAt: expiresAt);
      notifyListeners();
    }

    try {
      final Map<String, dynamic>? result =
          await _itemActions.setExpiry(token, itemId, expiresAt);
      unawaited(CacheService.instance.invalidateClipboardLists());
      // 服务端权威值回写（清除时响应 expiresAt 为 null，走 withoutExpiry）
      final DateTime? serverExpiry = _parseDate(result?['expiresAt']);
      final int idx = _items.indexWhere((item) => item.id == itemId);
      if (idx != -1) {
        _items[idx] = (serverExpiry == null)
            ? _items[idx].withoutExpiry()
            : _items[idx].copyWith(expiresAt: serverExpiry);
        notifyListeners();
      }
    } on Exception catch (e) {
      if (original != null) {
        _rollbackItem(itemId, original);
      }
      _error = e;
      notifyListeners();
      rethrow;
    }
  }

  /// 归档/取消归档：成功后按后端语义同步列表 —— 默认视图（view 缺省）
  /// 排除已归档、归档视图（view=archive）只含已归档，与当前视图不符的
  /// 条目移出列表；失败异常抛给 UI。
  Future<void> setArchived(String? token, String itemId, bool archived) async {
    try {
      await _itemActions.setArchived(token, itemId, archived);
      unawaited(CacheService.instance.invalidateClipboardLists());
      final int index = _items.indexWhere((item) => item.id == itemId);
      if (index != -1) {
        if (archived == _archiveView) {
          // 归档视图下的「取消归档」不会走到这（结果与视图不符才移出），
          // 保留分支以覆盖「默认视图收到归档条目残留」等边界
          _items[index] = _items[index].copyWith(isArchived: archived);
        } else {
          _items.removeAt(index);
          if (_totalItems > 0) _totalItems--;
        }
        notifyListeners();
      }
    } on Exception catch (e) {
      _error = e;
      notifyListeners();
      rethrow;
    }
  }

  /// 更新条目标签：成功后以服务端合并返回的 metadata 回写（回退本地值）；
  /// 失败异常抛给 UI。
  Future<void> updateTags(String? token, String itemId, List<String> tags) async {
    try {
      final Map<String, dynamic>? result =
          await _itemActions.updateTags(token, itemId, tags);
      unawaited(CacheService.instance.invalidateClipboardLists());
      final int index = _items.indexWhere((item) => item.id == itemId);
      if (index != -1) {
        final dynamic meta = result?['metadata'];
        final List<String> serverTags = (meta is Map<String, dynamic> &&
                meta['tags'] is List)
            ? (meta['tags'] as List).whereType<String>().toList()
            : tags;
        _items[index] = _items[index].copyWith(
          metadata: <String, dynamic>{..._items[index].metadata, 'tags': serverTags},
        );
        notifyListeners();
      }
    } on Exception catch (e) {
      _error = e;
      notifyListeners();
      rethrow;
    }
  }

  /// 动作失败回滚：按 id 恢复条目快照（条目可能已被重拉移出，找不到则忽略）。
  void _rollbackItem(String itemId, ClipboardItem snapshot) {
    final int index = _items.indexWhere((item) => item.id == itemId);
    if (index != -1) {
      _items[index] = snapshot;
    }
  }

  /// 展示层临时排序：置顶条目稳定前移（模拟服务端 ORDER BY pinned DESC）。
  /// 仅用于取消置顶后的过渡展示；成功重拉后以服务端顺序为准。
  void _sortPinnedFirst() {
    if (!_items.any((item) => item.isPinned)) return;
    final List<ClipboardItem> pinned =
        _items.where((item) => item.isPinned).toList();
    final List<ClipboardItem> rest =
        _items.where((item) => !item.isPinned).toList();
    _items = <ClipboardItem>[...pinned, ...rest];
  }

  // ---------------------------------------------------------------------------
  // 全量内容（复制用；对齐桌面端 useClipboard.ts 的取数路径）
  // ---------------------------------------------------------------------------

  /// 解析复制文本：已有完整内容直接返回；预览疑似截断（contentSize 未知或
  /// 预览长度 < contentSize）且为文本类条目时，拉取完整内容并回填本地缓存。
  /// 任何失败都退化为预览文本，不阻塞复制动作。
  ///
  /// B10：E2E 条目复制的一律是解密后的明文（图片条目为解密出的 dataUrl）；
  /// 解不出来（本设备不在 keys / 失败，占位态）时返回空串——UI 侧 clipboard_screen
  /// 对空文本有现成的「该条目暂无可复制的内容」SnackBar 提示——绝不把密文
  /// 或 '[E2E]' 占位串写进系统剪贴板。
  Future<String> resolveCopyText(String? token, String itemId) async {
    final index = _items.indexWhere((item) => item.id == itemId);
    if (index == -1) return '';

    final item = _items[index];

    if (_isE2eItem(item)) {
      final plain = await _decryptE2eItem(item);
      if (plain == null || plain.isEmpty) {
        debugPrint(
            '[ClipboardProvider] e2e: copy blocked (undecryptable) ${item.id}');
        return '';
      }
      _items[index] = _withE2ePlaintext(item, plain);
      notifyListeners();
      return plain;
    }

    if (!item.mayBeTruncated) return item.copyText;

    const fullTextTypes = {'text', 'link', 'code'};
    if (!fullTextTypes.contains(item.contentType)) return item.copyText;

    try {
      final full = await _api.getItemContent(token, itemId);
      if (full != null && full.isNotEmpty) {
        _items[index] = item.copyWith(fullContent: full);
        notifyListeners();
        return full;
      }
    } catch (_) {
      // 拉取失败：退化为预览文本（仅 >5000 字符时才会失真，属可接受降级）
    }
    return item.copyText;
  }

  // ---------------------------------------------------------------------------
  // WebSocket 实时同步（签名与接线保持不变）
  // ---------------------------------------------------------------------------

  /// 当前类型筛选是否放行该 contentType（null/空筛选 = 全部，恒放行）。
  bool _matchesContentTypeFilter(String contentType) {
    final filter = _contentTypeFilter;
    return filter == null || filter.isEmpty || filter == contentType;
  }

  /// Handle real-time updates from WebSocket
  ///
  /// F2：新条目与当前 [contentTypeFilter] 不匹配时不插入列表（否则会出现
  /// 「文本筛选下冒出图片条目」），改为累计 [pendingNewCount]（「有 N 条新内容」
  /// 浮条数据源），匹配则头插并清零 pending 计数（列表头部已是最新可见内容）。
  ///
  /// B10：E2E 条目（metadata.e2e 存在）先拉密文解密再入列表——解密动作在
  /// 落库/入列表之前（ws_service 的分发逻辑不变，此处只处理入列表的数据形态）：
  /// 成功 → 明文入列表；失败（本设备不在 keys 等）→ '[E2E]' 占位入列表，
  /// 不崩溃、不把密文当内容。解密含网络+密码学操作，走 _handleNewE2eItem 异步执行。
  void handleNewItem(Map<String, dynamic> data) {
    unawaited(CacheService.instance.invalidateClipboardLists());
    final raw = data['item'];
    final itemJson = raw is Map<String, dynamic> ? raw : data;
    if (itemJson['id'] == null) return;
    final newItem = ClipboardItem.fromJson(itemJson);
    if (_items.any((i) => i.id == newItem.id)) return;

    // G3：已过期条目不入列表（服务端过期过滤的移动端侧配套；
    // 也不占用「有 N 条新内容」浮条计数，静默丢弃即可）
    if (newItem.isExpired) return;

    if (_isE2eItem(newItem)) {
      unawaited(_handleNewE2eItem(newItem));
      return;
    }

    if (!_matchesContentTypeFilter(newItem.contentType) || _archiveView) {
      // 归档视图下新条目（未归档）同样被视图挡住，累计到浮条
      _pendingNewCount++;
      _notifyThrottler(() {
        notifyListeners();
      });
      return;
    }

    _items.insert(0, newItem);
    if (_totalItems > 0) _totalItems++;
    if (_pendingNewCount != 0) _pendingNewCount = 0;
    _notifyThrottler(() {
      notifyListeners();
    });
  }

  /// B10：E2E 新条目的异步入列（handleNewItem 的解密前置分支）。
  /// 解密成功/失败后的入列规则（类型筛选、浮条计数、头插）与明文条目完全一致。
  Future<void> _handleNewE2eItem(ClipboardItem newItem) async {
    final plain = await _decryptE2eItem(newItem);
    // 解密（网络往返）期间该条目可能已随下拉刷新/分页进入列表：不重复插入
    if (_items.any((i) => i.id == newItem.id)) return;
    final resolved = plain != null
        ? _withE2ePlaintext(newItem, plain)
        : _withE2ePlaceholder(newItem);

    if (!_matchesContentTypeFilter(resolved.contentType) || _archiveView) {
      // 归档视图下新条目（未归档）同样被视图挡住，累计到浮条
      _pendingNewCount++;
      _notifyThrottler(() {
        notifyListeners();
      });
      return;
    }

    _items.insert(0, resolved);
    if (_totalItems > 0) _totalItems++;
    if (_pendingNewCount != 0) _pendingNewCount = 0;
    _notifyThrottler(() {
      notifyListeners();
    });
  }

  /// Handle batch updates
  void handleBatchUpdate(List<Map<String, dynamic>> items) {
    unawaited(CacheService.instance.invalidateClipboardLists());
    var hasChanges = false;
    for (final itemData in items) {
      final newItem = ClipboardItem.fromJson(itemData);
      // G3：已过期条目不入列表（与 handleNewItem 同规则）
      if (newItem.isExpired) continue;
      if (!_items.any((i) => i.id == newItem.id)) {
        _items.insert(0, newItem);
        if (_totalItems > 0) _totalItems++;
        hasChanges = true;
      }
    }

    if (hasChanges) {
      notifyListeners();
    }
  }

  void handleDeletedItem(String itemId) {
    unawaited(CacheService.instance.invalidateClipboardLists());
    final before = _items.length;
    _items.removeWhere((item) => item.id == itemId);
    if (_items.length < before && _totalItems > 0) _totalItems--;
    notifyListeners();
  }

  void handleBatchDeleted(List<String> ids) {
    unawaited(CacheService.instance.invalidateClipboardLists());
    final before = _items.length;
    _items.removeWhere((item) => ids.contains(item.id));
    final removedCount = before - _items.length;
    if (removedCount > 0 && _totalItems > 0) {
      _totalItems = _totalItems > removedCount ? _totalItems - removedCount : 0;
    }
    notifyListeners();
  }

  void handleFavoriteChanged(String itemId, bool isFavorite) {
    unawaited(CacheService.instance.invalidateClipboardLists());
    final index = _items.indexWhere((item) => item.id == itemId);
    if (index != -1) {
      _items[index] = _items[index].copyWith(
        isFavorite: isFavorite,
        favoritedAt: isFavorite ? DateTime.now() : null,
      );
      notifyListeners();
    }
  }

  /// 清除缓存
  void clearCache() {
    _requestGeneration++;
    _loadingTokens.clear();
    _isLoading = false;
    _isRevalidating = false;
    _items.clear();
    _totalItems = 0;
    _page = 1;
    _hasMore = true;
    _pendingNewCount = 0;
    // B10：明文缓存一并丢弃（登出/清缓存后不得残留 E2E 解密明文）
    _e2ePlaintextCache.clear();
    notifyListeners();
  }

  /// 登出清理（P0-B S0-1）：缓存之外的全部用户态——搜索历史本地镜像、
  /// 本机设备 id 缓存、筛选/错误残留。设备 id 缓存必须清：下个账号会
  /// 重新注册设备，旧 id 属于上个账号。
  void clearUserData() {
    clearCache();
    _cachedDeviceId = null;
    _searchHistory = const <SearchHistoryItem>[];
    _lastRecordedQuery = null;
    _error = null;
    _searchQuery = null;
    _contentTypeFilter = null;
    _favoritesOnly = false;
    _filterDateRange = null;
    _filterDeviceId = null;
    _filterCustomFrom = null;
    _filterCustomTo = null;
    _archiveView = false;
  }

  static DateTime? _parseDate(dynamic v) =>
      v is String ? DateTime.tryParse(v) : null;
}
