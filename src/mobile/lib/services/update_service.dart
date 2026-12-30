import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../l10n/app_localizations.dart';
import 'app_exception.dart';
import 'server_config.dart';

/// 原生 getAppInfo 返回的本机应用信息（T7 `clipsync/updater` 通道契约）。
class AppUpdateInfo {
  final String versionName;
  final int versionCode;
  final String packageName;
  final String signingCertSha256;
  final List<String> supportedAbis;

  const AppUpdateInfo({
    required this.versionName,
    required this.versionCode,
    required this.packageName,
    required this.signingCertSha256,
    required this.supportedAbis,
  });

  factory AppUpdateInfo.fromMap(Map<dynamic, dynamic> map) {
    final rawAbis = map['supportedAbis'];
    final abis = rawAbis is List
        ? rawAbis
            .whereType<String>()
            .map((e) => e.trim())
            .where((e) => e.isNotEmpty)
            .toList(growable: false)
        : const <String>[];
    return AppUpdateInfo(
      versionName: map['versionName'] is String
          ? (map['versionName'] as String).trim()
          : '',
      versionCode: _asInt(map['versionCode']) ?? 0,
      packageName:
          map['packageName'] is String ? (map['packageName'] as String).trim() : '',
      signingCertSha256: map['signingCertSha256'] is String
          ? (map['signingCertSha256'] as String).trim()
          : '',
      supportedAbis: abis,
    );
  }

  /// 主 ABI（取 supportedAbis 第一个非空值）
  String? get primaryAbi {
    for (final abi in supportedAbis) {
      if (abi.isNotEmpty) return abi;
    }
    return null;
  }
}

/// 更新包信息（`platforms.android` 契约）。
class AndroidApkInfo {
  final String url;
  final int size;
  final String sha256;
  final String signingCertSha256;

  const AndroidApkInfo({
    required this.url,
    required this.size,
    required this.sha256,
    required this.signingCertSha256,
  });

  factory AndroidApkInfo.fromJson(Map<String, dynamic> json) {
    final rawUrl = json['url'];
    if (rawUrl is! String || rawUrl.trim().isEmpty) {
      throw const FormatException('apk.url is missing');
    }
    final size = _asInt(json['size']);
    if (size == null || size <= 0) {
      throw const FormatException('apk.size is invalid');
    }
    final rawSha = json['sha256'];
    if (rawSha is! String || rawSha.trim().isEmpty) {
      throw const FormatException('apk.sha256 is missing');
    }
    final rawCert = json['signingCertSha256'];
    if (rawCert is! String || rawCert.trim().isEmpty) {
      throw const FormatException('apk.signingCertSha256 is missing');
    }
    return AndroidApkInfo(
      url: rawUrl.trim(),
      size: size,
      sha256: rawSha.trim(),
      signingCertSha256: rawCert.trim(),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'url': url,
        'size': size,
        'sha256': sha256,
        'signingCertSha256': signingCertSha256,
      };
}

/// 移动端更新信息（`GET /api/app/updates/android` 200 响应）。
class AndroidUpdateInfo {
  final String versionName;
  final int versionCode;
  final String notes;
  final DateTime? pubDate;
  final bool forceUpdate;
  final AndroidApkInfo apk;

  const AndroidUpdateInfo({
    required this.versionName,
    required this.versionCode,
    required this.notes,
    required this.forceUpdate,
    required this.apk,
    this.pubDate,
  });

  factory AndroidUpdateInfo.fromJson(Map<String, dynamic> json) {
    final rawVersionName = json['versionName'];
    if (rawVersionName is! String || rawVersionName.trim().isEmpty) {
      throw const FormatException('versionName is missing');
    }
    final versionCode = _asInt(json['versionCode']);
    if (versionCode == null || versionCode <= 0) {
      throw const FormatException('versionCode is invalid');
    }
    final rawApk = json['apk'];
    if (rawApk is! Map) {
      throw const FormatException('apk is missing');
    }
    final rawPubDate = json['pubDate'];
    return AndroidUpdateInfo(
      versionName: rawVersionName.trim(),
      versionCode: versionCode,
      notes: json['notes'] is String ? json['notes'] as String : '',
      pubDate: rawPubDate is String && rawPubDate.isNotEmpty
          ? DateTime.tryParse(rawPubDate)
          : null,
      forceUpdate: json['forceUpdate'] == true,
      apk: AndroidApkInfo.fromJson(Map<String, dynamic>.from(rawApk)),
    );
  }

  /// 服务端下发的版本是否比当前安装的 versionCode 更新
  bool isNewerThan(int currentVersionCode) =>
      UpdateService.isNewerVersion(
        remoteVersionCode: versionCode,
        currentVersionCode: currentVersionCode,
      );
}

/// 原生更新通道抛出的可读错误（code 由 T7 `UpdaterChannel.kt` 约定）。
class UpdateException implements Exception {
  final String code;
  final String? message;

  const UpdateException(this.code, [this.message]);

  /// 映射为面向用户的中文提示。
  String localizedMessage(AppLocalizations l10n) {
    final upper = code.toUpperCase();
    if (upper.contains('SIGNATURE')) return l10n.updateErrorSignatureMismatch;
    if (upper.contains('CHECKSUM') ||
        upper.contains('SHA') ||
        upper.contains('HASH') ||
        upper.contains('DIGEST')) {
      return l10n.updateErrorChecksumMismatch;
    }
    if (upper.contains('SPACE') || upper.contains('STORAGE')) {
      return l10n.updateErrorInsufficientSpace;
    }
    if (upper.contains('HTTPS') ||
        upper.contains('INSECURE') ||
        upper.contains('SCHEME')) {
      return l10n.updateErrorHttpsRequired;
    }
    if (upper.contains('PERMISSION')) return l10n.updateErrorPermission;
    if (upper.contains('TIMEOUT')) return l10n.updateErrorTimeout;
    if (upper.contains('SIZE')) return l10n.updateErrorSizeMismatch;
    if (upper.contains('DOWNLOAD')) return l10n.updateErrorDownload;
    if (upper.contains('INSTALL')) return l10n.updateErrorInstall;
    final detail = message?.trim();
    return (detail != null && detail.isNotEmpty)
        ? '${l10n.updateErrorUnknown}（$detail）'
        : l10n.updateErrorUnknown;
  }

  @override
  String toString() =>
      'UpdateException($code${message != null ? ': $message' : ''})';
}

/// 应用内自动更新服务（T5，规格 §3.3）。
///
/// - MethodChannel `clipsync/updater`（T7 原生实现）：
///   `getAppInfo` / `canInstall` / `requestInstallPermission` /
///   `downloadAndInstall`，并监听原生回调 `updateProgress({downloaded,total})`；
/// - `checkForUpdate()`：GET `$baseUrl/api/app/updates/android`，204 → null，
///   200 → [AndroidUpdateInfo]；
/// - 自动检查节流：SharedPreferences `last_update_check_at`（24h）+
///   `auto_check_update` 开关（默认 true）；
/// - 原生不可用（MissingPluginException）时优雅降级（返回 null/false，不崩）。
class UpdateService {
  UpdateService({http.Client? client, String? baseUrl})
      : _client = client,
        _baseUrlOverride = baseUrl {
    _ensureProgressHandler();
  }

  static const MethodChannel _channel = MethodChannel('clipsync/updater');

  /// 上次自动/手动检查成功的时间（毫秒时间戳）
  static const String prefLastCheckAt = 'last_update_check_at';

  /// 自动检查开关（默认 true）
  static const String prefAutoCheck = 'auto_check_update';

  /// 灰度分桶稳定客户端标识
  static const String prefClientId = 'update_client_id';

  static const Duration autoCheckInterval = Duration(hours: 24);
  static const Duration requestTimeout = Duration(seconds: 10);

  /// 下载进度（0.0 ~ 1.0；null 表示尚未收到进度）。
  /// 由原生 `updateProgress` 回调更新，UI 通过 ValueListenableBuilder 订阅。
  static final ValueNotifier<double?> progressNotifier =
      ValueNotifier<double?>(null);

  static bool _handlerRegistered = false;

  final http.Client? _client;
  final String? _baseUrlOverride;

  String get _baseUrl => _baseUrlOverride ?? ServerConfig.baseUrl;

  ValueNotifier<double?> get progress => progressNotifier;

  void resetProgress() => progressNotifier.value = null;

  // ---------------------------------------------------------------------------
  // 纯逻辑（便于单测）
  // ---------------------------------------------------------------------------

  /// 服务端版本是否比当前版本新（比较 versionCode）
  static bool isNewerVersion({
    required int remoteVersionCode,
    required int currentVersionCode,
  }) =>
      remoteVersionCode > currentVersionCode;

  /// 距上次检查是否已超过节流间隔（lastCheckedAt 为 null 视为到期）
  static bool isCheckDue({
    required DateTime? lastCheckedAt,
    required DateTime now,
    Duration interval = autoCheckInterval,
  }) {
    if (lastCheckedAt == null) return true;
    return !now.isBefore(lastCheckedAt.add(interval));
  }

  /// 是否应执行启动自动检查（开关开启且已过节流间隔）
  static bool shouldAutoCheckNow({
    required bool enabled,
    required DateTime? lastCheckedAt,
    required DateTime now,
    Duration interval = autoCheckInterval,
  }) =>
      enabled && isCheckDue(lastCheckedAt: lastCheckedAt, now: now, interval: interval);

  // ---------------------------------------------------------------------------
  // 原生通道
  // ---------------------------------------------------------------------------

  static void _ensureProgressHandler() {
    if (_handlerRegistered) return;
    _handlerRegistered = true;
    _channel.setMethodCallHandler((MethodCall call) async {
      if (call.method == 'updateProgress') {
        final args = call.arguments;
        if (args is Map) {
          final downloaded = _asInt(args['downloaded']);
          final total = _asInt(args['total']);
          if (downloaded != null && total != null && total > 0) {
            final value = (downloaded / total).clamp(0.0, 1.0).toDouble();
            progressNotifier.value = value;
          }
        }
      }
      return null;
    });
  }

  /// 读取本机应用信息（versionCode / 签名 / ABI 等）。原生不可用返回 null。
  Future<AppUpdateInfo?> getAppInfo() async {
    try {
      final map = await _channel.invokeMapMethod<String, dynamic>('getAppInfo');
      if (map == null) return null;
      return AppUpdateInfo.fromMap(map);
    } on MissingPluginException {
      return null;
    } on PlatformException catch (e) {
      debugPrint('[UpdateService] getAppInfo failed: ${e.code} ${e.message}');
      return null;
    } catch (e) {
      debugPrint('[UpdateService] getAppInfo parse failed: $e');
      return null;
    }
  }

  /// 是否已获得「安装未知来源应用」权限。原生不可用返回 false。
  Future<bool> canInstall() async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('canInstall');
      return result?['allowed'] == true;
    } on MissingPluginException {
      return false;
    } on PlatformException catch (e) {
      debugPrint('[UpdateService] canInstall failed: ${e.code} ${e.message}');
      return false;
    }
  }

  /// 请求安装权限（未授权时原生会跳系统设置页）。
  /// 返回当前是否已允许；原生不可用返回 false。
  Future<bool> requestInstallPermission() async {
    try {
      final result = await _channel
          .invokeMapMethod<String, dynamic>('requestInstallPermission');
      return result?['allowed'] == true;
    } on MissingPluginException {
      return false;
    } on PlatformException catch (e) {
      debugPrint(
          '[UpdateService] requestInstallPermission failed: ${e.code} ${e.message}');
      return false;
    }
  }

  /// 调起原生下载并安装。返回是否成功拉起系统安装界面；
  /// 原生不可用返回 false；原生业务错误抛 [UpdateException]。
  Future<bool> downloadAndInstall({
    required String url,
    required String sha256,
    required int size,
    required String signingCertSha256,
  }) async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>(
        'downloadAndInstall',
        <String, dynamic>{
          'url': url,
          'sha256': sha256,
          'size': size,
          'signingCertSha256': signingCertSha256,
        },
      );
      return result?['launched'] == true;
    } on MissingPluginException {
      return false;
    } on PlatformException catch (e) {
      throw UpdateException(e.code, e.message);
    }
  }

  /// 当前版本展示文案（优先原生 getAppInfo，其次 PackageInfo）。
  Future<String?> getCurrentVersionLabel() async {
    final info = await getAppInfo();
    if (info != null && info.versionName.isNotEmpty) {
      return info.versionCode > 0
          ? '${info.versionName} (${info.versionCode})'
          : info.versionName;
    }
    try {
      final pkg = await PackageInfo.fromPlatform();
      final version = pkg.version.trim();
      final build = pkg.buildNumber.trim();
      if (version.isEmpty) return null;
      return build.isEmpty ? version : '$version ($build)';
    } catch (_) {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // 检查更新
  // ---------------------------------------------------------------------------

  /// 查询是否有 Android 更新。
  ///
  /// - 204 或无法确定当前版本 → null；
  /// - 200 → [AndroidUpdateInfo]；
  /// - 网络错误抛 [AppErrorCodes.networkError]，其他失败抛
  ///   [AppErrorCodes.checkUpdateFailed]。
  Future<AndroidUpdateInfo?> checkForUpdate({
    int? versionCode,
    String? abi,
    String? cid,
    Duration timeout = requestTimeout,
  }) async {
    var code = versionCode;
    var abiValue = abi;
    if (code == null || abiValue == null || abiValue.trim().isEmpty) {
      final info = await getAppInfo();
      code ??= info?.versionCode;
      if (abiValue == null || abiValue.trim().isEmpty) {
        abiValue = info?.primaryAbi;
      }
    }
    if (code == null) {
      code = await _fallbackVersionCode();
    }
    if (code == null) {
      return null;
    }

    final resolvedCid =
        (cid != null && cid.trim().isNotEmpty) ? cid.trim() : await _resolveCid();
    final query = <String, String>{
      'versionCode': '$code',
      'cid': resolvedCid,
      if (abiValue != null && abiValue.trim().isNotEmpty) 'abi': abiValue.trim(),
    };
    final uri = Uri.parse('$_baseUrl/api/app/updates/android')
        .replace(queryParameters: query);

    final client = _client ?? http.Client();
    final http.Response response;
    try {
      response = await client
          .get(uri, headers: const <String, String>{'Accept': 'application/json'})
          .timeout(timeout);
    } on TimeoutException {
      throw const AppException(AppErrorCodes.networkError);
    } on SocketException {
      throw const AppException(AppErrorCodes.networkError);
    } on http.ClientException {
      throw const AppException(AppErrorCodes.networkError);
    } finally {
      if (_client == null) client.close();
    }

    if (response.statusCode == 204) return null;
    if (response.statusCode != 200) {
      throw AppException(
        AppErrorCodes.checkUpdateFailed,
        'HTTP ${response.statusCode}',
      );
    }
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('update response is not a JSON object');
      }
      return AndroidUpdateInfo.fromJson(decoded);
    } on FormatException catch (e) {
      throw AppException(
        AppErrorCodes.checkUpdateFailed,
        '响应格式错误（${e.message}）',
      );
    } catch (_) {
      throw const AppException(AppErrorCodes.checkUpdateFailed, '响应格式错误');
    }
  }

  Future<int?> _fallbackVersionCode() async {
    try {
      final pkg = await PackageInfo.fromPlatform();
      return int.tryParse(pkg.buildNumber.trim());
    } catch (_) {
      return null;
    }
  }

  Future<String> _resolveCid() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final existing = prefs.getString(prefClientId);
      if (existing != null && existing.isNotEmpty) return existing;
      final random = Random.secure();
      final id = List<String>.generate(
        16,
        (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ).join();
      await prefs.setString(prefClientId, id);
      return id;
    } catch (_) {
      return 'unknown';
    }
  }

  // ---------------------------------------------------------------------------
  // 自动检查节流 / 开关
  // ---------------------------------------------------------------------------

  Future<bool> isAutoCheckEnabled() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getBool(prefAutoCheck) ?? true;
    } catch (_) {
      return true;
    }
  }

  Future<void> setAutoCheckEnabled(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(prefAutoCheck, enabled);
  }

  Future<DateTime?> lastCheckAt() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return _parseLastCheck(prefs.get(prefLastCheckAt));
    } catch (_) {
      return null;
    }
  }

  Future<void> markChecked({DateTime? at}) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(
      prefLastCheckAt,
      (at ?? DateTime.now()).millisecondsSinceEpoch,
    );
  }

  /// 启动自动检查是否到期（开关开启 + 24h 节流）。
  Future<bool> shouldAutoCheck({DateTime? now}) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final enabled = prefs.getBool(prefAutoCheck) ?? true;
      final last = _parseLastCheck(prefs.get(prefLastCheckAt));
      return shouldAutoCheckNow(
        enabled: enabled,
        lastCheckedAt: last,
        now: now ?? DateTime.now(),
      );
    } catch (_) {
      return false;
    }
  }

  static DateTime? _parseLastCheck(Object? raw) {
    if (raw is int) return DateTime.fromMillisecondsSinceEpoch(raw);
    if (raw is String) {
      final asInt = int.tryParse(raw.trim());
      if (asInt != null) return DateTime.fromMillisecondsSinceEpoch(asInt);
      return DateTime.tryParse(raw);
    }
    return null;
  }
}

int? _asInt(dynamic value) {
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) return int.tryParse(value.trim());
  return null;
}
