import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';

import 'server_config.dart';
import 'token_store.dart';

/// WS 调试日志统一出口：release 构建一律不输出（S1-5），
/// 且任何调用点都不得拼入 token / csrf 值
void _wsLog(String message) {
  if (kDebugMode) {
    debugPrint('[WsDebug] $message');
  }
}

class WsService {
  WebSocketChannel? _channel;
  String? _token;
  String? _deviceId;
  bool _isConnected = false;
  Timer? _heartbeatTimer;
  Timer? _reconnectTimer;
  Timer? _registerTimer;
  int _reconnectAttempts = 0;
  static const int _maxReconnectAttempts = 10;

  // B1 pong 看门狗：每次发送 ping 时检查距上次 pong 是否超过 _pongTimeout，
  // 超时即判定半开连接（NAT 超时 / Doze 后 TCP 已死但本地无感知，永远等不到
  // onDone），主动销毁通道并走既有重连流程。对齐桌面端
  // useWebSocket.ts 的 PONG_TIMEOUT = 35s；ping 间隔保持 30s 不变。
  static const Duration _pongTimeout = Duration(seconds: 35);
  DateTime? _lastPongAt;

  /// 连接代数：防止上一次连接流程（异步获取 csrf 途中）与新一轮连接重叠
  /// 造成重复开通道；新 connect 会使旧的 in-flight 流程作废。
  int _connectEpoch = 0;

  // Callbacks
  void Function(Map<String, dynamic>)? onNewClipboard;
  void Function(String)? onClipboardDeleted;
  void Function(List<String>)? onClipboardBatchDeleted;
  void Function(String, bool)? onClipboardFavorite;
  void Function()? onConnected;
  void Function()? onDisconnected;

  /// 全局 new_clipboard 钩子（T3.4 即时通知）。
  ///
  /// 与 [onNewClipboard] 并行触发：WsProvider 已占用 onNewClipboard 走列表更新，
  /// 本地通知由 main.dart 静态挂载本钩子，避免 WsProvider 介入。
  static void Function(Map<String, dynamic> msg)? globalNewClipboardHook;

  /// 全局 feature_flags.updated 钩子：管理台切换功能开关后的全端广播。
  /// 由 main.dart 挂载到 FeatureFlagsProvider.applyFlags，入口显隐即时生效。
  static void Function(Map<String, dynamic> msg)? globalFeatureFlagsHook;

  /// 全局 maintenance.updated 钩子（CO-21）：管理台切换维护模式的全端广播。
  /// 由 main.dart 挂载到 FeatureFlagsProvider.applyMaintenance，
  /// home_screen 维护横幅即时出现/消失。
  static void Function(Map<String, dynamic> msg)? globalMaintenanceHook;

  /// AF-41：全局 force_logout 钩子——管理台「远程下线」本设备。
  /// 由 main.dart 挂载：清登录态（TokenStore/Provider）并回登录页；
  /// 服务端已同时以 4003 关闭本连接，须先停自动重连再断开，避免立刻重连复活。
  static void Function(Map<String, dynamic> msg)? globalForceLogoutHook;
  bool _forceLoggedOut = false;

  bool get isConnected => _isConnected;

  void connect({required String token, required String deviceId}) {
    _token = token;
    _deviceId = deviceId;
    // AF-41：重新登录（connect 被重新调用）即重新信任设备，解除远程下线防重连标记
    _forceLoggedOut = false;
    _reconnectAttempts = 0;
    _connect();
  }

  /// T3.3 生产握手：GET /api/ws/csrf-token（Bearer 鉴权）获取一次性 csrf_token
  /// （60s TTL、单次使用），拼进握手 URL `?csrf_token=...`。
  ///
  /// - 失败重取一次；两次都失败时降级为不带 csrf 直连（开发环境后端不校验；
  ///   生产环境后端会拒绝本次连接，走既有断线退避重连再取）。
  /// - 对齐桌面端 src/desktop/src/composables/useWebSocket.ts 的 fetchWsCsrf 流程。
  Future<String> _fetchWsCsrf() async {
    if (_token == null || _token!.isEmpty) return '';

    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        // 每次尝试都重新解析 token：401 触发静默续期后重试可用新令牌
        final bearer = await TokenStore.getAccessToken() ?? _token;
        if (bearer == null || bearer.isEmpty) return '';
        final response = await http
            .get(
              Uri.parse('${ServerConfig.baseUrl}/api/ws/csrf-token'),
              headers: <String, String>{'Authorization': 'Bearer $bearer'},
            )
            .timeout(const Duration(seconds: 10));
        if (response.statusCode == 200) {
          final decoded = jsonDecode(response.body);
          if (decoded is Map<String, dynamic>) {
            final csrf = decoded['csrfToken'];
            if (csrf is String && csrf.isNotEmpty) return csrf;
          }
        } else {
          // 401 等：token 可能已过期，先尝试静默续期再重取
          await TokenStore.refreshAccessToken();
        }
      } catch (_) {
        // 网络异常：进入下一次重试
      }
    }
    return '';
  }

  /// 串行化守卫：防止并发 _connect 开出双通道互相顶替
  /// （真机日志实证：双连接互踢 → "Connection closed before full header" 循环）
  bool _connecting = false;

  Future<void> _connect() async {
    final token = _token;
    if (token == null) return;
    if (_connecting || _isConnected) return; // 已在连接中/已连接：防重入
    _connecting = true;

    // 使旧的 in-flight 连接流程作废
    final epoch = ++_connectEpoch;
    _wsLog('_connect deviceId=$_deviceId');

    final csrf = await _fetchWsCsrf();
    _connecting = false;
    if (epoch != _connectEpoch) return; // 已被新一轮 connect/disconnect 取代
    if (csrf.isEmpty) {
      // csrf 获取失败：本轮不建裸连接（服务端会拒绝），走退避重连下一轮重取
      _wsLog('csrf unavailable — schedule reconnect');
      _scheduleReconnect();
      return;
    }

    final query = <String, String>{'token': token, 'csrf_token': csrf};
    final uri = Uri.parse('${ServerConfig.wsUrl}/ws').replace(
      queryParameters: query,
    );

    final channel = WebSocketChannel.connect(uri);
    _channel = channel;
    // S1-5：绝不打印握手 URI（query 携带 token/csrf），只留 host/path
    _wsLog('channel opened ${uri.scheme}://${uri.host}:${uri.port}${uri.path}');

    // 连接成功（首帧消息到达）后重置重连计数，让后续断线拥有完整的
    // 指数退避序列；否则失败 10 次后将永久放弃重连
    channel.stream.listen(
      (data) {
        if (_reconnectAttempts != 0) _reconnectAttempts = 0;
        if (data is! String) return;
        // P3（2026-10-25 审计）：畸形帧的 jsonDecode 异常会逃进 zone 杀死监听，
        // 连接失去 onDone/onError 兜底——包 try/catch 静默丢弃
        final dynamic decoded;
        try {
          decoded = jsonDecode(data);
        } catch (_) {
          return;
        }
        if (decoded is Map<String, dynamic>) {
          _handleMessage(decoded);
        }
      },
      onDone: () {
        if (epoch != _connectEpoch) return;
        _isConnected = false;
        _connecting = false;
        _heartbeatTimer?.cancel();
        _lastPongAt = null;
        onDisconnected?.call();
        _scheduleReconnect();
      },
      onError: (error) {
        if (epoch != _connectEpoch) return;
        _wsLog('onError: $error');
        _isConnected = false;
        _connecting = false;
        _heartbeatTimer?.cancel();
        _lastPongAt = null;
        onDisconnected?.call();
        _scheduleReconnect();
      },
    );

    // Send register after a short delay（后端 10s 未注册即踢线 4005）
    _registerTimer?.cancel();
    _registerTimer = Timer(const Duration(milliseconds: 500), () {
      if (_deviceId != null) {
        _wsLog('>> register deviceId=$_deviceId');
        send({'type': 'register', 'deviceId': _deviceId});
      } else {
        _wsLog('register skipped: _deviceId is null');
      }
    });

    // Start heartbeat
    // 连接建立即初始化 lastPongAt：给首个 pong 一个完整的超时窗口
    _lastPongAt = DateTime.now();
    _heartbeatTimer?.cancel();
    _heartbeatTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      // pong 看门狗：距上次 pong 超过 _pongTimeout → 半开连接，
      // 销毁当前通道并复用既有断线退避重连流程（本 tick 不再发 ping）
      final lastPong = _lastPongAt;
      if (lastPong != null &&
          DateTime.now().difference(lastPong) > _pongTimeout) {
        _wsLog('pong timeout (>35s) — half-open connection, forcing reconnect');
        _forceReconnect();
        return;
      }
      send({'type': 'ping'});
    });
  }

  void _handleMessage(Map<String, dynamic> msg) {
    switch (msg['type']) {
      case 'registered':
        _isConnected = true;
        _reconnectAttempts = 0;
        onConnected?.call();
        break;
      case 'pong':
        // 看门狗刷新：证明连接双向可用
        _lastPongAt = DateTime.now();
        break;
      case 'new_clipboard':
        onNewClipboard?.call(msg);
        // T3.4：即时本地通知（钩子由 main.dart 挂载，未挂载时为空操作）
        globalNewClipboardHook?.call(msg);
        break;
      case 'clipboard_deleted':
        if (msg['itemId'] != null) {
          onClipboardDeleted?.call(msg['itemId'] as String);
        } else if (msg['itemIds'] != null) {
          final ids = (msg['itemIds'] as List).cast<String>();
          onClipboardBatchDeleted?.call(ids);
        }
        break;
      case 'clipboard_favorite':
        onClipboardFavorite?.call(
          msg['itemId'] as String,
          msg['isFavorite'] as bool,
        );
        break;
      case 'feature_flags.updated':
        // 管理台切换功能开关的全端广播 → FeatureFlagsProvider 即时更新
        globalFeatureFlagsHook?.call(msg);
        break;
      case 'maintenance.updated':
        // CO-21：维护模式切换的全端广播 → 横幅即时切换 + 暂停采集
        // （模式照抄 feature_flags.updated：钩子由 main.dart 挂载，未挂载时空操作）
        globalMaintenanceHook?.call(msg);
        break;
      case 'force_logout':
        // AF-41：管理台「远程下线」本设备——服务端紧随其后以 4003 关闭连接。
        // 置防重连标记（避免 onDone 的指数退避把设备立刻"复活"），
        // 断开通道后交由 main.dart 挂载的全局钩子清登录态回登录页。
        _forceLoggedOut = true;
        globalForceLogoutHook?.call(msg);
        _channel?.sink.close(4003, 'Force offline by admin');
        _channel = null;
        _isConnected = false;
        break;
      case 'error':
        _wsLog('server error: ${msg['message']}');
        break;
    }
  }

  void send(Map<String, dynamic> message) {
    try {
      _channel?.sink.add(jsonEncode(message));
    } catch (_) {
      // sink 已关闭：等待 onDone 触发重连
    }
  }

  /// pong 看门狗判定半开连接后的强制重连：主动销毁当前通道，
  /// 复用既有断线流程（onDisconnected → _scheduleReconnect 指数退避）。
  ///
  /// 半开连接下 sink.close() 的 close 帧可能永远得不到对端确认，
  /// onDone 不会触发——因此必须在此显式调度重连，不能只靠 close 回调。
  /// 递增 _connectEpoch 作废旧通道迟到的 onDone/onError，避免二次调度。
  void _forceReconnect() {
    _connectEpoch++;
    _heartbeatTimer?.cancel();
    try {
      _channel?.sink.close();
    } catch (_) {
      // 通道已死：直接进入重连调度
    }
    _channel = null;
    _isConnected = false;
    _lastPongAt = null;
    onDisconnected?.call();
    _scheduleReconnect();
  }

  void _scheduleReconnect() {
    // AF-41：被管理台远程下线后禁止自动重连（否则设备立刻"复活"继续同步）；
    // 用户重新登录时 connect() 会被重新调用，届时重置标记。
    if (_forceLoggedOut) {
      _wsLog('force logged out — reconnect suppressed');
      return;
    }
    if (_reconnectAttempts >= _maxReconnectAttempts) return;
    _reconnectAttempts++;

    // Exponential backoff: 1s, 2s, 4s, 8s, 16s, 30s (max)
    final delaySeconds = (1 << (_reconnectAttempts - 1).clamp(0, 5)).clamp(1, 30);

    // Add jitter (±20%) to prevent thundering herd.
    // ⚠️ 首次重连 delaySeconds=1 → jitterRange=0 → `x % 0` 抛
    // IntegerDivisionByZeroException，且异常发生在断线回调内，
    // 会直接杀死重连调度（WS 一断即永久死亡）——必须零值保护
    final jitterRange = delaySeconds <= 1 ? 0 : (delaySeconds * 0.2).round();
    final jitter = jitterRange <= 0
        ? 0
        : (DateTime.now().millisecondsSinceEpoch % (jitterRange * 2)) - jitterRange;
    final finalDelaySeconds = (delaySeconds + jitter).clamp(1, 30);

    final delay = Duration(seconds: finalDelaySeconds);

    _reconnectTimer?.cancel();
    _reconnectTimer = Timer(delay, _connect);
  }

  void disconnect() {
    // 使 in-flight 的连接流程作废（否则断开后异步 csrf 返回还会重开通道）
    _connectEpoch++;
    _heartbeatTimer?.cancel();
    _reconnectTimer?.cancel();
    _registerTimer?.cancel();
    _channel?.sink.close();
    _isConnected = false;
    _lastPongAt = null;
  }

  void dispose() {
    disconnect();
  }
}
