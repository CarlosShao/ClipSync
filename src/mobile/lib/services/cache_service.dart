import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

/// 缓存策略枚举
enum CacheStrategy {
  /// 仅内存缓存
  memoryOnly,

  /// 仅磁盘缓存
  diskOnly,

  /// 内存 + 磁盘缓存
  memoryAndDisk,

  /// 不缓存
  noCache,
}

/// 缓存项
class CacheItem<T> {
  final String key;
  final T value;
  final DateTime expiresAt;
  final DateTime createdAt;
  final int size;

  CacheItem({
    required this.key,
    required this.value,
    required this.expiresAt,
    required this.createdAt,
    this.size = 0,
  });

  bool get isExpired => DateTime.now().isAfter(expiresAt);

  Map<String, dynamic> toJson() => {
        'key': key,
        'value': value,
        'expiresAt': expiresAt.toIso8601String(),
        'createdAt': createdAt.toIso8601String(),
        'size': size,
      };

  factory CacheItem.fromJson(Map<String, dynamic> json) => CacheItem<T>(
        key: json['key'] as String,
        value: json['value'] as T,
        expiresAt: DateTime.parse(json['expiresAt'] as String),
        createdAt: DateTime.parse(json['createdAt'] as String),
        size: json['size'] as int? ?? 0,
      );
}

/// 生成带用户命名空间的缓存键（所有内存与磁盘读写的唯一键形式）。
String buildScopedCacheKey(String key, {String userScope = ''}) {
  final scope = userScope.trim();
  return scope.isEmpty ? 'anonymous:$key' : 'u_$scope:$key';
}

/// 由 scoped key 生成安全磁盘文件名：SHA-256(scopedKey) + .cache。
String cacheFileNameForKey(String key, {String userScope = ''}) {
  final scoped = buildScopedCacheKey(key, userScope: userScope);
  return '${sha256.convert(utf8.encode(scoped)).toString()}.cache';
}

/// 去掉 scoped key 的命名空间前缀，返回业务原始 key。
String unscopedCacheKey(String scopedKey) {
  if (scopedKey.startsWith('anonymous:')) {
    return scopedKey.substring('anonymous:'.length);
  }
  if (scopedKey.startsWith('u_')) {
    final idx = scopedKey.indexOf(':');
    if (idx > 2) return scopedKey.substring(idx + 1);
  }
  return scopedKey;
}

class _DiskEntry {
  int size;
  DateTime modified;
  String scopedKey;

  _DiskEntry({
    required this.size,
    required this.modified,
    required this.scopedKey,
  });
}

/// 缓存服务
class CacheService {
  static CacheService? _instance;
  static CacheService get instance => _instance ??= CacheService._();

  CacheService._();

  /// 测试可替换磁盘目录提供者，避免依赖平台插件。
  static Future<Directory> Function()? debugDocumentsDirectoryProvider;

  /// 内存缓存（键一律为 [_scopedKey] 结果）
  final Map<String, CacheItem<dynamic>> _memoryCache = <String, CacheItem<dynamic>>{};

  /// 磁盘缓存目录
  Directory? _cacheDir;

  /// 磁盘文件索引：文件名 -> 大小/mtime/scopedKey（避免每次写入全目录 stat）
  final Map<String, _DiskEntry> _diskIndex = {};
  int _diskBytes = 0;
  int _writesSinceCalibration = 0;
  static const int _calibrateWriteInterval = 20;

  /// 缓存配置
  int _maxMemoryCacheSize = 100;
  int _maxDiskCacheSize = 50 * 1024 * 1024;
  Duration _defaultTTL = const Duration(hours: 1);

  String _userScope = '';

  /// 登录后由 SessionCleanup.onUserSignedIn 调用；切换用户即丢弃全部内存缓存
  void setUserScope(String? userId) {
    final scope = (userId == null || userId.isEmpty) ? '' : userId;
    if (scope == _userScope) return;
    _userScope = scope;
    _memoryCache.clear();
  }

  String get currentUserScope => _userScope;

  String _scopedKey(String key) =>
      buildScopedCacheKey(key, userScope: _userScope);

  String _scopePrefix() =>
      _userScope.isEmpty ? 'anonymous:' : 'u_$_userScope:';

  String _fileNameForScopedKey(String scopedKey) =>
      '${sha256.convert(utf8.encode(scopedKey)).toString()}.cache';

  /// 初始化缓存服务
  Future<void> initialize({
    int maxMemoryCacheSize = 100,
    int maxDiskCacheSize = 50 * 1024 * 1024,
    Duration defaultTTL = const Duration(hours: 1),
  }) async {
    _maxMemoryCacheSize = maxMemoryCacheSize;
    _maxDiskCacheSize = maxDiskCacheSize;
    _defaultTTL = defaultTTL;

    final provider = debugDocumentsDirectoryProvider;
    final appDir = await (provider != null
        ? provider()
        : getApplicationDocumentsDirectory());
    _cacheDir = Directory('${appDir.path}/cache');
    if (!await _cacheDir!.exists()) {
      await _cacheDir!.create(recursive: true);
    }

    // 先清理旧版明文/非哈希文件名与无命名空间缓存，再索引合法缓存
    await _cleanupUnscopedCache();
    await _rebuildDiskIndex();
    await _cleanupExpiredCache();
    await _enforceDiskLimit();

    debugPrint(
        'CacheService initialized with memory limit: $maxMemoryCacheSize, disk limit: ${maxDiskCacheSize ~/ 1024}KB');
  }

  static final RegExp _hashedCacheName =
      RegExp(r'^[0-9a-f]{64}\.cache$');

  Future<void> _cleanupUnscopedCache() async {
    if (_cacheDir == null) return;
    try {
      final files = await _cacheDir!.list().toList();
      for (final file in files) {
        if (file is File && file.path.endsWith('.cache')) {
          final name = file.uri.pathSegments.last;
          if (!_hashedCacheName.hasMatch(name)) {
            await file.delete();
          }
        }
      }
    } catch (e) {
      debugPrint('CacheService unscoped cleanup failed: $e');
    }
  }

  Future<void> _rebuildDiskIndex() async {
    if (_cacheDir == null) return;
    _diskIndex.clear();
    _diskBytes = 0;
    try {
      final entities = await _cacheDir!.list().toList();
      for (final entity in entities) {
        if (entity is! File) continue;
        final name = entity.uri.pathSegments.last;
        if (!_hashedCacheName.hasMatch(name)) continue;
        final stat = await entity.stat();
        String scopedKey = '';
        try {
          final json = jsonDecode(await entity.readAsString());
          if (json is Map<String, dynamic> && json['key'] is String) {
            scopedKey = json['key'] as String;
          }
        } catch (_) {
          // 无法解析 key 的文件保留给过期清理处理
        }
        _diskIndex[name] =
            _DiskEntry(size: stat.size, modified: stat.modified, scopedKey: scopedKey);
        _diskBytes += stat.size;
      }
    } catch (e) {
      debugPrint('CacheService disk index rebuild failed: $e');
    }
  }

  /// 获取缓存（key 传业务原始 key，内部统一 scoped）
  Future<T?> get<T>(String key,
      {CacheStrategy strategy = CacheStrategy.memoryAndDisk}) async {
    switch (strategy) {
      case CacheStrategy.memoryOnly:
        return _getFromMemory<T>(_scopedKey(key));
      case CacheStrategy.diskOnly:
        return await _getFromDisk<T>(_scopedKey(key));
      case CacheStrategy.memoryAndDisk:
        final memoryValue = _getFromMemory<T>(_scopedKey(key));
        if (memoryValue != null) return memoryValue;
        final diskValue = await _getFromDisk<T>(_scopedKey(key));
        if (diskValue != null) {
          final remaining = _lastRemainingTtl;
          _putToMemory(_scopedKey(key), diskValue, remaining ?? _defaultTTL);
          return diskValue;
        }
        return null;
      case CacheStrategy.noCache:
        return null;
    }
  }

  Duration? _lastRemainingTtl;

  Future<void> set<T>(String key, T value,
      {Duration? ttl, CacheStrategy strategy = CacheStrategy.memoryAndDisk}) async {
    final effectiveTTL = ttl ?? _defaultTTL;
    final scoped = _scopedKey(key);
    switch (strategy) {
      case CacheStrategy.memoryOnly:
        _putToMemory(scoped, value, effectiveTTL);
        break;
      case CacheStrategy.diskOnly:
        await _putToDisk(scoped, value, effectiveTTL);
        break;
      case CacheStrategy.memoryAndDisk:
        _putToMemory(scoped, value, effectiveTTL);
        await _putToDisk(scoped, value, effectiveTTL);
        break;
      case CacheStrategy.noCache:
        break;
    }
  }

  Future<void> remove(String key,
      {CacheStrategy strategy = CacheStrategy.memoryAndDisk}) async {
    final scoped = _scopedKey(key);
    switch (strategy) {
      case CacheStrategy.memoryOnly:
        _memoryCache.remove(scoped);
        break;
      case CacheStrategy.diskOnly:
        await _removeFromDisk(scoped);
        break;
      case CacheStrategy.memoryAndDisk:
        _memoryCache.remove(scoped);
        await _removeFromDisk(scoped);
        break;
      case CacheStrategy.noCache:
        break;
    }
  }

  /// 按原始 key 谓词删除当前用户（及匹配项）的内存与磁盘缓存。
  /// predicate 会收到去命名空间后的业务 key。
  Future<void> removeWhere(bool Function(String key) predicate) async {
    _memoryCache.removeWhere((scoped, _) => predicate(unscopedCacheKey(scoped)));
    if (_cacheDir == null) return;
    final toDelete = <String>[];
    for (final entry in _diskIndex.entries) {
      final raw = entry.value.scopedKey.isEmpty
          ? ''
          : unscopedCacheKey(entry.value.scopedKey);
      if (raw.isNotEmpty && predicate(raw)) {
        toDelete.add(entry.key);
      }
    }
    // 索引未命中时兜底扫描磁盘文件（如 initialize 尚未建立索引）
    if (_diskIndex.isEmpty && _cacheDir != null && await _cacheDir!.exists()) {
      final files = await _cacheDir!.list().toList();
      for (final f in files.whereType<File>()) {
        final name = f.uri.pathSegments.last;
        if (_hashedCacheName.hasMatch(name) && !toDelete.contains(name)) {
          try {
            final json = jsonDecode(await f.readAsString());
            if (json is Map<String, dynamic> && json['key'] is String) {
              final raw = unscopedCacheKey(json['key'] as String);
              if (predicate(raw)) toDelete.add(name);
            }
          } catch (_) {}
        }
      }
    }
    for (final name in toDelete) {
      await _deleteDiskFile(name);
    }
  }

  /// 使剪贴板列表缓存（含分页与筛选签名）失效，同时按当前用户范围清理。
  Future<void> invalidateClipboardLists() async {
    final prefix = _scopePrefix();
    _memoryCache.removeWhere((scoped, _) =>
        scoped.startsWith(prefix) &&
        unscopedCacheKey(scoped).startsWith('clipboard_list'));
    if (_cacheDir == null) return;
    final toDelete = _diskIndex.entries
        .where((e) =>
            e.value.scopedKey.startsWith(prefix) &&
            unscopedCacheKey(e.value.scopedKey).startsWith('clipboard_list'))
        .map((e) => e.key)
        .toList();
    // 兜底扫描索引外的磁盘缓存文件，确保写后磁盘也无残留旧列表
    if (await _cacheDir!.exists()) {
      final known = _diskIndex.keys.toSet();
      for (final f in (await _cacheDir!.list().toList()).whereType<File>()) {
        final name = f.uri.pathSegments.last;
        if (_hashedCacheName.hasMatch(name) && !known.contains(name)) {
          try {
            final json = jsonDecode(await f.readAsString());
            if (json is Map<String, dynamic> && json['key'] is String) {
              final scoped = json['key'] as String;
              if (scoped.startsWith(prefix) &&
                  unscopedCacheKey(scoped).startsWith('clipboard_list')) {
                toDelete.add(name);
              }
            }
          } catch (_) {}
        }
      }
    }
    for (final name in toDelete.toSet()) {
      await _deleteDiskFile(name);
    }
  }

  /// 清空所有缓存（保留当前 user scope）
  Future<void> clear({CacheStrategy strategy = CacheStrategy.memoryAndDisk}) async {
    switch (strategy) {
      case CacheStrategy.memoryOnly:
        _memoryCache.clear();
        break;
      case CacheStrategy.diskOnly:
        await _clearDiskCache();
        break;
      case CacheStrategy.memoryAndDisk:
        _memoryCache.clear();
        await _clearDiskCache();
        break;
      case CacheStrategy.noCache:
        break;
    }
  }

  /// 仅清空当前用户 scope 的内存与磁盘缓存，不影响其他用户缓存，也不改 scope。
  Future<void> clearCurrentUser() async {
    final prefix = _scopePrefix();
    _memoryCache.removeWhere((k, _) => k.startsWith(prefix));
    if (_cacheDir == null) return;
    final toDelete = _diskIndex.entries
        .where((e) => e.value.scopedKey.startsWith(prefix))
        .map((e) => e.key)
        .toSet();
    if (await _cacheDir!.exists()) {
      for (final f in (await _cacheDir!.list().toList()).whereType<File>()) {
        final name = f.uri.pathSegments.last;
        if (!_hashedCacheName.hasMatch(name) || toDelete.contains(name)) {
          continue;
        }
        try {
          final json = jsonDecode(await f.readAsString());
          if (json is Map<String, dynamic> &&
              (json['key'] as String?)?.startsWith(prefix) == true) {
            toDelete.add(name);
          }
        } catch (_) {
          // 损坏文件不属于特定用户时留给全量清理
        }
      }
    }
    for (final name in toDelete) {
      await _deleteDiskFile(name);
    }
  }

  Future<Map<String, dynamic>> getStats() async {
    return {
      'memory': _getMemoryStats(),
      'disk': {
        'count': _diskIndex.length,
        'totalSize': _diskBytes,
        'maxSize': _maxDiskCacheSize,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 内存缓存操作
  // ---------------------------------------------------------------------------

  T? _getFromMemory<T>(String scopedKey) {
    final item = _memoryCache[scopedKey];
    if (item == null) return null;
    if (item.isExpired) {
      _memoryCache.remove(scopedKey);
      return null;
    }
    try {
      return item.value as T;
    } catch (_) {
      return null;
    }
  }

  void _putToMemory<T>(String scopedKey, T value, Duration ttl) {
    if (!_memoryCache.containsKey(scopedKey) &&
        _memoryCache.length >= _maxMemoryCacheSize) {
      _evictOldestMemoryCache();
    }
    _memoryCache[scopedKey] = CacheItem<T>(
      key: scopedKey,
      value: value,
      expiresAt: DateTime.now().add(ttl),
      createdAt: DateTime.now(),
      size: _estimateSize(value),
    );
  }

  void _evictOldestMemoryCache() {
    if (_memoryCache.isEmpty) return;
    String? oldestKey;
    DateTime? oldestTime;
    for (final entry in _memoryCache.entries) {
      if (oldestTime == null || entry.value.createdAt.isBefore(oldestTime)) {
        oldestTime = entry.value.createdAt;
        oldestKey = entry.key;
      }
    }
    if (oldestKey != null) _memoryCache.remove(oldestKey);
  }

  Map<String, dynamic> _getMemoryStats() {
    int totalSize = 0;
    int expiredCount = 0;
    for (final item in _memoryCache.values) {
      totalSize += item.size;
      if (item.isExpired) expiredCount++;
    }
    return {
      'count': _memoryCache.length,
      'totalSize': totalSize,
      'expiredCount': expiredCount,
      'maxSize': _maxMemoryCacheSize,
    };
  }

  // ---------------------------------------------------------------------------
  // 磁盘缓存操作
  // ---------------------------------------------------------------------------

  String _pathForName(String name) => '${_cacheDir!.path}/$name';

  Future<T?> _getFromDisk<T>(String scopedKey) async {
    if (_cacheDir == null) return null;
    final name = _fileNameForScopedKey(scopedKey);
    final file = File(_pathForName(name));
    if (!await file.exists()) return null;

    try {
      final content = await file.readAsString();
      final json = jsonDecode(content) as Map<String, dynamic>;
      final item = CacheItem<dynamic>.fromJson(json);
      // 校验文件内记录的 scoped key 与请求一致，防串用户/防碰撞
      if (item.key != scopedKey || item.isExpired) {
        await _deleteDiskFile(name);
        return null;
      }
      final stat = await file.stat();
      _trackWriteTouch(name, stat);
      _lastRemainingTtl = item.expiresAt.difference(DateTime.now());
      if (_lastRemainingTtl != null && _lastRemainingTtl!.isNegative) {
        return null;
      }
      final value = item.value as T;
      return value;
    } catch (e) {
      debugPrint('Error reading disk cache: $e');
      await _deleteDiskFile(name);
      return null;
    }
  }

  void _trackWriteTouch(String name, FileStat stat) {
    final existing = _diskIndex[name];
    if (existing != null) _diskBytes -= existing.size;
    _diskIndex[name] =
        _DiskEntry(size: stat.size, modified: stat.modified, scopedKey: existing?.scopedKey ?? '');
    _diskBytes += stat.size;
  }

  Future<void> _putToDisk<T>(
      String scopedKey, T value, Duration ttl) async {
    if (_cacheDir == null) return;
    final item = CacheItem<T>(
      key: scopedKey,
      value: value,
      expiresAt: DateTime.now().add(ttl),
      createdAt: DateTime.now(),
      size: _estimateSize(value),
    );
    final name = _fileNameForScopedKey(scopedKey);
    final file = File(_pathForName(name));
    try {
      final bytes = utf8.encode(jsonEncode(item.toJson()));
      await file.writeAsBytes(bytes, flush: true);
      final now = DateTime.now();
      final old = _diskIndex[name];
      if (old != null) _diskBytes -= old.size;
      _diskIndex[name] =
          _DiskEntry(size: bytes.length, modified: now, scopedKey: scopedKey);
      _diskBytes += bytes.length;

      // 增量阈值检查 + 每 N 次写入异步校准，不做每次全目录 list+stat
      _writesSinceCalibration++;
      if (_diskBytes > _maxDiskCacheSize ||
          _writesSinceCalibration >= _calibrateWriteInterval) {
        unawaited(_calibrateDiskAsync());
      }
    } catch (e) {
      debugPrint('Error writing disk cache: $e');
    }
  }

  Future<void> _calibrateDiskAsync() async {
    _writesSinceCalibration = 0;
    try {
      if (_cacheDir == null || !await _cacheDir!.exists()) return;
      await _rebuildDiskIndex();
      await _enforceDiskLimit();
    } catch (e) {
      debugPrint('CacheService disk calibration failed: $e');
    }
  }

  Future<void> _removeFromDisk(String scopedKey) async {
    if (_cacheDir == null) return;
    await _deleteDiskFile(_fileNameForScopedKey(scopedKey));
  }

  Future<void> _deleteDiskFile(String name) async {
    final file = File(_pathForName(name));
    try {
      if (await file.exists()) {
        final stat = await file.stat();
        await file.delete();
        final indexed = _diskIndex.remove(name);
        final size = indexed?.size ?? stat.size;
        _diskBytes = (_diskBytes - size).clamp(0, _diskBytes);
      } else {
        final indexed = _diskIndex.remove(name);
        if (indexed != null) {
          _diskBytes = (_diskBytes - indexed.size).clamp(0, _diskBytes);
        }
      }
    } catch (e) {
      debugPrint('Error deleting disk cache: $e');
    }
  }

  Future<void> _clearDiskCache() async {
    if (_cacheDir == null) return;
    if (await _cacheDir!.exists()) {
      await _cacheDir!.delete(recursive: true);
      await _cacheDir!.create(recursive: true);
    }
    _diskIndex.clear();
    _diskBytes = 0;
    _writesSinceCalibration = 0;
  }

  Future<void> _enforceDiskLimit() async {
    if (_diskBytes <= _maxDiskCacheSize) return;
    final targetFree = _diskBytes - (_maxDiskCacheSize * 0.8).floor();
    if (targetFree <= 0) return;
    final entries = _diskIndex.entries.toList()
      ..sort((a, b) => a.value.modified.compareTo(b.value.modified));
    int freed = 0;
    for (final entry in entries) {
      if (freed >= targetFree || _diskBytes <= _maxDiskCacheSize * 0.8) break;
      freed += entry.value.size;
      await _deleteDiskFile(entry.key);
    }
  }

  Future<void> _cleanupExpiredCache() async {
    if (_cacheDir == null) return;
    final names = _diskIndex.keys.toList();
    for (final name in names) {
      try {
        final file = File(_pathForName(name));
        final json = jsonDecode(await file.readAsString()) as Map<String, dynamic>;
        final item = CacheItem<dynamic>.fromJson(json);
        final key = item.key;
        if (item.isExpired || key != _diskIndex[name]?.scopedKey) {
          await _deleteDiskFile(name);
        }
      } catch (_) {
        await _deleteDiskFile(name);
      }
    }
  }

  int _estimateSize(dynamic value) {
    if (value is String) {
      return value.length * 2;
    } else if (value is List) {
      return value.length * 100;
    } else if (value is Map) {
      return value.length * 100;
    } else {
      return 100;
    }
  }
}

/// 缓存装饰器，为现有服务添加缓存功能
class CacheDecorator {
  final CacheService _cacheService = CacheService.instance;

  Future<T?> cachedOperation<T>(
    String key,
    Future<T> Function() operation, {
    Duration? ttl,
    CacheStrategy strategy = CacheStrategy.memoryAndDisk,
    bool forceRefresh = false,
  }) async {
    if (!forceRefresh) {
      final cached = await _cacheService.get<T>(key, strategy: strategy);
      if (cached != null) {
        return cached;
      }
    }

    final result = await operation();
    if (result != null) {
      await _cacheService.set<T>(key, result, ttl: ttl, strategy: strategy);
    }
    return result;
  }
}

/// 缓存键生成器
class CacheKeys {
  static String userList() => 'user_list';
  static String userListWithPage(int page) => 'user_list_page_$page';
  static String userDetail(String id) => 'user_detail_$id';
  static String clipboardList() => 'clipboard_list';
  static String clipboardListWithPage(int page) => 'clipboard_list_page_$page';
  static String clipboardDetail(String id) => 'clipboard_detail_$id';
  static String deviceList() => 'device_list';
  static String deviceDetail(String id) => 'device_detail_$id';
  static String settings() => 'settings';
  static String userProfile() => 'user_profile';
}
