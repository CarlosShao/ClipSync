import 'dart:async';
import 'dart:io';

import '../l10n/app_localizations.dart';

/// 应用错误码（A3 服务层文案与 model 解耦）。
///
/// 服务层抛 [AppException] 时只携带错误码与可选技术 detail（如 HTTP 状态码、
/// 后端 error 文案），面向用户的文案由 UI 层按 code 经 l10n 映射。
class AppErrorCodes {
  AppErrorCodes._();

  /// 未登录：缺少访问令牌（TokenStore 无 access token）
  static const String noToken = 'noToken';

  /// 验证码发送失败
  static const String sendCodeFailed = 'sendCodeFailed';

  /// 登录失败
  static const String loginFailed = 'loginFailed';

  /// 获取用户资料失败
  static const String fetchProfileFailed = 'fetchProfileFailed';

  /// 用户资料更新失败（C6 账号区块；arb 暂无专属 key，经 detail / errorUnknown 兜底）
  static const String updateProfileFailed = 'updateProfileFailed';

  /// 剪贴板列表加载失败
  static const String fetchClipboardFailed = 'fetchClipboardFailed';

  /// 剪贴板条目完整内容获取失败
  static const String fetchItemContentFailed = 'fetchItemContentFailed';

  /// 收藏 toggle 失败
  static const String toggleFavoriteFailed = 'toggleFavoriteFailed';

  /// 剪贴板条目删除失败
  static const String deleteItemFailed = 'deleteItemFailed';

  /// 设备列表加载失败
  static const String fetchDevicesFailed = 'fetchDevicesFailed';

  /// 设备注册失败
  static const String registerDeviceFailed = 'registerDeviceFailed';

  /// 设备解绑失败
  static const String removeDeviceFailed = 'removeDeviceFailed';

  /// 活跃会话列表加载失败
  static const String fetchSessionsFailed = 'fetchSessionsFailed';

  /// 会话吊销失败
  static const String revokeFailed = 'revokeFailed';

  /// 模板列表加载失败
  static const String fetchTemplatesFailed = 'fetchTemplatesFailed';

  /// 模板渲染失败
  static const String renderTemplateFailed = 'renderTemplateFailed';

  /// 模板变量默认值获取失败（C4；arb 暂无专属 key，经 detail / errorUnknown 兜底）
  static const String fetchTemplateVarsFailed = 'fetchTemplateVarsFailed';

  /// 模板变量默认值保存失败（C4；arb 暂无专属 key，经 detail / errorUnknown 兜底）
  static const String saveTemplateVarsFailed = 'saveTemplateVarsFailed';

  /// 模板创建失败（C4；arb 暂无专属 key，经 detail / errorUnknown 兜底）
  static const String createTemplateFailed = 'createTemplateFailed';

  /// 模板更新失败（C4；arb 暂无专属 key，经 detail / errorUnknown 兜底）
  static const String updateTemplateFailed = 'updateTemplateFailed';

  /// 模板删除失败（C4；arb 暂无专属 key，经 detail / errorUnknown 兜底）
  static const String deleteTemplateFailed = 'deleteTemplateFailed';

  /// 收藏夹分组列表加载失败
  static const String fetchCollectionsFailed = 'fetchCollectionsFailed';

  /// 收藏夹组内条目加载失败
  static const String fetchCollectionItemsFailed = 'fetchCollectionItemsFailed';

  /// 收藏夹分组创建失败
  static const String createCollectionFailed = 'createCollectionFailed';

  /// 收藏夹分组删除失败
  static const String deleteCollectionFailed = 'deleteCollectionFailed';

  /// 收藏夹分组更新（改名/图标）失败（C1；arb 暂无专属 key，映射 errorUnknown）
  static const String renameCollectionFailed = 'renameCollectionFailed';

  /// 收藏夹分组层级移动失败（C1；arb 暂无专属 key，映射 errorUnknown）
  static const String moveCollectionFailed = 'moveCollectionFailed';

  /// 收藏夹分组排序失败（C1；arb 暂无专属 key，映射 errorUnknown）
  static const String reorderCollectionsFailed = 'reorderCollectionsFailed';

  /// 条目加入收藏夹分组失败（C1；arb 暂无专属 key，映射 errorUnknown）
  static const String addItemToCollectionFailed = 'addItemToCollectionFailed';

  /// 条目移出收藏夹分组失败（C1；arb 暂无专属 key，映射 errorUnknown）
  static const String removeItemFromCollectionFailed = 'removeItemFromCollectionFailed';

  /// 套餐列表获取失败
  static const String fetchPlansFailed = 'fetchPlansFailed';

  /// 当前订阅获取失败
  static const String fetchCurrentSubFailed = 'fetchCurrentSubFailed';

  /// 取消订阅失败
  static const String cancelSubFailed = 'cancelSubFailed';

  /// 恢复订阅失败
  static const String resumeSubFailed = 'resumeSubFailed';

  /// 账单列表获取失败
  static const String fetchInvoicesFailed = 'fetchInvoicesFailed';

  /// 剪贴板内容上传失败
  static const String uploadFailed = 'uploadFailed';

  /// 服务端通知偏好获取失败（B3 通知设置页）
  static const String fetchNotificationPrefsFailed = 'fetchNotificationPrefsFailed';

  /// 服务端通知偏好保存失败（B3 通知设置页）
  static const String updateNotificationPrefsFailed = 'updateNotificationPrefsFailed';

  /// 共享链接列表获取失败（C5 共享链接页）
  static const String fetchSharedLinksFailed = 'fetchSharedLinksFailed';

  /// 共享链接创建失败（C5 共享链接页 / 条目详情入口）
  static const String createSharedLinkFailed = 'createSharedLinkFailed';

  /// 共享链接撤销失败（C5 共享链接页）
  static const String revokeSharedLinkFailed = 'revokeSharedLinkFailed';

  /// 站内通知列表获取失败（C5 通知中心页）
  static const String fetchNotificationsFailed = 'fetchNotificationsFailed';

  /// 站内通知标记已读失败（C5 通知中心页）
  static const String markNotificationReadFailed = 'markNotificationReadFailed';

  /// 系统公告列表获取失败（CO-35 公告页）
  static const String fetchAnnouncementsFailed = 'fetchAnnouncementsFailed';

  /// 提交用户反馈失败（T5 意见反馈）
  static const String submitFeedbackFailed = 'submitFeedbackFailed';

  /// 检查应用更新失败（T5 自动更新）
  static const String checkUpdateFailed = 'checkUpdateFailed';

  /// 搜索历史获取/记录/清空失败（C2；arb 无专属 key，映射 detail/errorUnknown）
  static const String fetchSearchHistoryFailed = 'fetchSearchHistoryFailed';

  // ---------------------------------------------------------------------------
  // C3 条目动作（置顶/过期/归档/标签/解锁）。arb 冻结无专属失败 key，
  // 除 wrongPassword（有预置 key）外均经 message() 的 detail / errorUnknown 兜底。
  // ---------------------------------------------------------------------------

  /// 置顶/取消置顶失败
  static const String pinFailed = 'pinFailed';

  /// 设置/清除过期时间失败
  static const String setExpiryFailed = 'setExpiryFailed';

  /// 归档/取消归档失败
  static const String archiveFailed = 'archiveFailed';

  /// 条目标签更新失败
  static const String updateTagsFailed = 'updateTagsFailed';

  /// 受保护条目解锁失败（非密码错误的其他失败）
  static const String unlockFailed = 'unlockFailed';

  /// 受保护条目密码错误（后端 401 Invalid password；arb 预置 wrongPassword key）
  static const String wrongPassword = 'wrongPassword';

  /// 文件下载失败
  static const String downloadFailed = 'downloadFailed';

  /// 设备未注册（本机无有效设备 id，无法上传/同步）
  static const String deviceNotRegistered = 'deviceNotRegistered';

  /// 网络异常（Socket / 超时）
  static const String networkError = 'networkError';

  /// 未识别错误
  static const String unknown = 'unknown';
}

/// 带 code 的应用异常（服务层统一抛出，UI 层经 l10n 映射文案）。
///
/// - [code]：[AppErrorCodes] 中的稳定错误码，UI 据此选 l10n 文案；
/// - [detail]：可选技术详情（HTTP 状态码、后端 error 文案等），已知 code
///   时以「（detail）」附在文案尾部展示，未识别 code 时兜底展示。
class AppException implements Exception {
  const AppException(this.code, [this.detail]);

  /// 稳定错误码（[AppErrorCodes]）
  final String code;

  /// 可选技术详情（HTTP 状态码 / 后端错误文案）
  final String? detail;

  /// 映射为面向用户的文案：已知 code → l10n 文案（detail 非空时附在尾部）；
  /// 未识别 code → detail，detail 也为空 → 通用错误文案。
  String message(AppLocalizations l10n) {
    final String? d = (detail != null && detail!.isNotEmpty) ? detail : null;
    final String? base = _localizedMessage(l10n, code);
    if (base == null) {
      return d ?? l10n.errorUnknown;
    }
    return d == null ? base : '$base（$d）';
  }
}

/// code → l10n 文案映射；未识别的 code 返回 null（由调用方兜底）。
String? _localizedMessage(AppLocalizations l10n, String code) {
  switch (code) {
    case AppErrorCodes.noToken:
      return l10n.errorNoToken;
    case AppErrorCodes.sendCodeFailed:
      return l10n.errorSendCode;
    case AppErrorCodes.loginFailed:
      return l10n.loginFailed;
    case AppErrorCodes.fetchProfileFailed:
      return l10n.errorFetchProfile;
    case AppErrorCodes.fetchClipboardFailed:
      return l10n.errorFetchClipboard;
    case AppErrorCodes.fetchItemContentFailed:
      return l10n.errorFetchItemContent;
    case AppErrorCodes.toggleFavoriteFailed:
      return l10n.favoriteFailed;
    case AppErrorCodes.deleteItemFailed:
      return l10n.deleteFailed;
    case AppErrorCodes.fetchDevicesFailed:
      return l10n.devicesLoadFailed;
    case AppErrorCodes.registerDeviceFailed:
      return l10n.errorRegisterDevice;
    case AppErrorCodes.removeDeviceFailed:
      return l10n.errorRemoveDevice;
    case AppErrorCodes.fetchSessionsFailed:
      return l10n.sessionsLoadFailed;
    case AppErrorCodes.revokeFailed:
      return l10n.revokeFailed;
    case AppErrorCodes.fetchTemplatesFailed:
      return l10n.errorFetchTemplates;
    case AppErrorCodes.renderTemplateFailed:
      return l10n.errorRenderTemplate;
    case AppErrorCodes.fetchCollectionsFailed:
      return l10n.errorFetchCollections;
    case AppErrorCodes.fetchCollectionItemsFailed:
      return l10n.errorFetchCollectionItems;
    case AppErrorCodes.createCollectionFailed:
      return l10n.errorCreateCollection;
    case AppErrorCodes.deleteCollectionFailed:
      return l10n.errorDeleteCollection;
    case AppErrorCodes.fetchPlansFailed:
      return l10n.errorFetchPlans;
    case AppErrorCodes.fetchCurrentSubFailed:
      return l10n.errorFetchCurrentSub;
    case AppErrorCodes.cancelSubFailed:
      return l10n.errorCancelSub;
    case AppErrorCodes.resumeSubFailed:
      return l10n.errorResumeSub;
    case AppErrorCodes.fetchInvoicesFailed:
      return l10n.errorFetchInvoices;
    case AppErrorCodes.uploadFailed:
      return l10n.errorUpload;
    case AppErrorCodes.fetchNotificationPrefsFailed:
      return l10n.errorFetchNotificationPrefs;
    case AppErrorCodes.updateNotificationPrefsFailed:
      return l10n.errorUpdateNotificationPrefs;
    case AppErrorCodes.fetchNotificationsFailed:
      // C5：arb 无独立 key，复用通知中心加载失败文案（notifLoadFailed）
      return l10n.notifLoadFailed;
    case AppErrorCodes.fetchAnnouncementsFailed:
      // CO-35：公告页加载失败（arb 专属 key announcementsLoadFailed）
      return l10n.announcementsLoadFailed;
    case AppErrorCodes.submitFeedbackFailed:
      return l10n.feedbackSubmitFailed;
    case AppErrorCodes.checkUpdateFailed:
      return l10n.updateCheckFailed;
    // C5：fetchSharedLinksFailed / createSharedLinkFailed /
    // revokeSharedLinkFailed / markNotificationReadFailed 暂无对应 arb key
    // （arb 冻结不可加），经 message() 的 detail / errorUnknown 兜底展示。
    case AppErrorCodes.downloadFailed:
      return l10n.errorDownload;
    case AppErrorCodes.deviceNotRegistered:
      return l10n.errorDeviceNotRegistered;
    case AppErrorCodes.networkError:
      return l10n.errorNetwork;
    case AppErrorCodes.wrongPassword:
      // C3：arb 预置 wrongPassword key，直接映射（detail 不附加，避免
      // 「密码错误（HTTP 401）」这类技术噪音）
      return l10n.wrongPassword;
    default:
      return null;
  }
}

/// UI 错误兜底转换：把任意抛出对象转为可展示文案。
///
/// - [AppException] → 按 code 映射 l10n（见 [AppException.message]）；
/// - 网络/超时异常 → errorNetwork 文案；
/// - 其余 Exception → 去掉「Exception: 」前缀的原样文本（历史兜底）；
/// - 其他类型（String 存量、null 等）→ 通用错误文案。
String friendlyError(Object? error, AppLocalizations l10n) {
  if (error is AppException) {
    return error.message(l10n);
  }
  if (error is SocketException || error is TimeoutException) {
    return l10n.errorNetwork;
  }
  if (error is Exception) {
    final String raw =
        error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
    return raw.isEmpty ? l10n.errorUnknown : raw;
  }
  return l10n.errorUnknown;
}
