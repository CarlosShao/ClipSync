import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

import 'app_exception.dart';
import 'server_config.dart';
import 'token_store.dart';

/// 反馈附件（图片转 `data:<mimeType>;base64,...` 随请求提交）。
///
/// 与服务端 `POST /api/feedback` 的 attachments 项一一对应：
/// `{ name, mimeType, size?, dataUrl }`（size 为解码后的字节数）。
class FeedbackAttachment {
  final String name;
  final String mimeType;
  final int size;
  final String dataUrl;

  const FeedbackAttachment({
    required this.name,
    required this.mimeType,
    required this.size,
    required this.dataUrl,
  });

  Map<String, dynamic> toJson() => <String, dynamic>{
        'name': name,
        'mimeType': mimeType,
        'size': size,
        'dataUrl': dataUrl,
      };
}

/// 提交反馈结果（`POST /api/feedback` 响应）。
///
/// 服务端同步 GitHub 是尽力而为：落库成功即 200，`githubSynced` 为 false 时
/// `githubIssueUrl` 可能为 null，不影响反馈已提交的事实。
class FeedbackSubmitResult {
  final bool ok;
  final int? id;
  final String? githubIssueUrl;
  final bool githubSynced;
  final int? githubIssueNumber;

  const FeedbackSubmitResult({
    required this.ok,
    this.id,
    this.githubIssueUrl,
    this.githubSynced = false,
    this.githubIssueNumber,
  });

  factory FeedbackSubmitResult.fromJson(Map<String, dynamic> json) {
    final rawId = json['id'];
    final rawIssueNumber = json['githubIssueNumber'];
    final rawUrl = json['githubIssueUrl'];
    return FeedbackSubmitResult(
      ok: json['ok'] != false,
      id: rawId is int ? rawId : int.tryParse('$rawId'),
      githubIssueUrl: rawUrl is String && rawUrl.isNotEmpty ? rawUrl : null,
      githubSynced: json['githubSynced'] == true,
      githubIssueNumber: rawIssueNumber is int
          ? rawIssueNumber
          : int.tryParse('$rawIssueNumber'),
    );
  }
}

/// 意见反馈 API 封装（T5，对齐服务端 `POST /api/feedback`）。
///
/// - Bearer 认证：未显式传 token 时从 [TokenStore] 读取；
/// - 请求体：`{ title, category, content, contact?, appVersion?, platform?, attachments? }`；
/// - 校验失败/网络异常统一抛 [AppException]（code 为
///   [AppErrorCodes.submitFeedbackFailed]，detail 为可读中文/服务端信息）。
class FeedbackApiService {
  /// 组装请求体（纯函数，便于单测）：空的可选字段不发送，附件为空时不发送。
  static Map<String, dynamic> buildPayload({
    required String title,
    required String category,
    required String content,
    String? contact,
    String? appVersion,
    String? platform,
    List<FeedbackAttachment> attachments = const <FeedbackAttachment>[],
  }) {
    final payload = <String, dynamic>{
      'title': title.trim(),
      'category': category,
      'content': content.trim(),
    };
    final trimmedContact = contact?.trim();
    if (trimmedContact != null && trimmedContact.isNotEmpty) {
      payload['contact'] = trimmedContact;
    }
    final trimmedVersion = appVersion?.trim();
    if (trimmedVersion != null && trimmedVersion.isNotEmpty) {
      payload['appVersion'] = trimmedVersion;
    }
    final trimmedPlatform = platform?.trim();
    if (trimmedPlatform != null && trimmedPlatform.isNotEmpty) {
      payload['platform'] = trimmedPlatform;
    }
    if (attachments.isNotEmpty) {
      payload['attachments'] =
          attachments.map((a) => a.toJson()).toList(growable: false);
    }
    return payload;
  }

  /// 提交反馈。
  ///
  /// [client] 仅用于测试注入；不传时每次请求自建并关闭。
  Future<FeedbackSubmitResult> submitFeedback({
    required String title,
    required String category,
    required String content,
    String? contact,
    String? appVersion,
    String? platform,
    List<FeedbackAttachment> attachments = const <FeedbackAttachment>[],
    String? token,
    http.Client? client,
  }) async {
    final resolvedToken = token ?? await TokenStore.getAccessToken();
    if (resolvedToken == null || resolvedToken.isEmpty) {
      throw const AppException(AppErrorCodes.noToken);
    }

    final payload = buildPayload(
      title: title,
      category: category,
      content: content,
      contact: contact,
      appVersion: appVersion,
      platform: platform,
      attachments: attachments,
    );

    final ownedClient = client == null ? http.Client() : null;
    final http.Response response;
    try {
      response = await (client ?? ownedClient!)
          .post(
            Uri.parse('${ServerConfig.baseUrl}/api/feedback'),
            headers: <String, String>{
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $resolvedToken',
            },
            body: jsonEncode(payload),
          )
          .timeout(const Duration(seconds: 60));
    } on TimeoutException {
      throw const AppException(AppErrorCodes.networkError);
    } on SocketException {
      throw const AppException(AppErrorCodes.networkError);
    } on http.ClientException {
      throw const AppException(AppErrorCodes.networkError);
    } finally {
      ownedClient?.close();
    }

    if (response.statusCode != 200) {
      throw _mapErrorResponse(response);
    }

    try {
      final decoded = jsonDecode(response.body);
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('feedback response is not a JSON object');
      }
      return FeedbackSubmitResult.fromJson(decoded);
    } catch (_) {
      throw const AppException(AppErrorCodes.submitFeedbackFailed, '响应格式错误');
    }
  }

  /// 将非 200 响应转为带可读中文 detail 的 [AppException]。
  static AppException _mapErrorResponse(http.Response response) {
    String? serverError;
    String? code;
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is Map<String, dynamic>) {
        final rawError = decoded['error'] ?? decoded['message'];
        if (rawError is String && rawError.isNotEmpty) serverError = rawError;
        final rawCode = decoded['code'];
        if (rawCode is String && rawCode.isNotEmpty) code = rawCode;
      }
    } catch (_) {
      // 响应体非 JSON：仅保留 HTTP 状态码
    }

    if (response.statusCode == 401) {
      return const AppException(AppErrorCodes.noToken);
    }

    final localized = _localizeServerCode(code);
    final detail = localized ??
        (serverError != null
            ? (code != null ? '$serverError（$code）' : serverError)
            : 'HTTP ${response.statusCode}');
    return AppException(AppErrorCodes.submitFeedbackFailed, detail);
  }

  /// 常见稳定错误码 → 中文提示（未覆盖时返回 null，由服务端文案兜底）。
  static String? _localizeServerCode(String? code) {
    if (code == null) return null;
    switch (code) {
      case 'FEEDBACK_TITLE_REQUIRED':
        return '标题不能为空';
      case 'FEEDBACK_TITLE_TOO_LONG':
        return '标题不能超过 200 个字符';
      case 'FEEDBACK_CONTENT_REQUIRED':
        return '详细描述不能为空';
      case 'FEEDBACK_CONTENT_TOO_LONG':
        return '详细描述不能超过 5000 个字符';
      case 'FEEDBACK_CATEGORY_INVALID':
        return '反馈类型无效';
      case 'FEEDBACK_CONTACT_TOO_LONG':
        return '联系方式不能超过 200 个字符';
      case 'FEEDBACK_STORE_FAILED':
        return '服务器保存反馈失败，请稍后重试';
    }
    if (code.startsWith('FEEDBACK_ATTACHMENT_')) {
      if (code.contains('TOTAL')) return '附件总大小不能超过 20MB';
      if (code.contains('MANY') || code.contains('COUNT') || code.contains('LIMIT')) {
        return '附件数量超过限制（最多 5 个）';
      }
      if (code.contains('LARGE') || code.contains('SIZE')) {
        return '单个附件大小不符合要求（最大 8MB）';
      }
      if (code.contains('TYPE') || code.contains('MIME')) {
        return '不支持的附件格式';
      }
      return '附件校验失败';
    }
    return null;
  }
}
