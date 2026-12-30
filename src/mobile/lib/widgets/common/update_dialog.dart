import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/app_localizations.dart';
import '../../services/app_exception.dart';
import '../../services/update_service.dart';
import '../../theme/app_theme.dart';

/// 手动检查更新（设置页「检查更新」按钮）。
///
/// - 无更新 → SnackBar「已是最新版本」；
/// - 有更新 → 弹出更新对话框（强制更新不可取消）；
/// - 失败 → SnackBar 展示可读错误（网络异常 / HTTP 状态码等）。
Future<void> runManualUpdateCheck(
  BuildContext context, {
  UpdateService? service,
}) async {
  final l10n = AppLocalizations.of(context);
  final messenger = ScaffoldMessenger.of(context);
  final svc = service ?? UpdateService();
  try {
    final info = await svc.checkForUpdate();
    if (!context.mounted) return;
    if (info == null) {
      messenger
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(l10n.updateUpToDate)));
      return;
    }
    await showUpdateAvailableDialog(context, info: info, service: svc);
  } catch (e) {
    debugPrint('[Update] manual check failed: $e');
    if (!context.mounted) return;
    final String message;
    if (e is AppException) {
      message = friendlyError(e, l10n);
    } else {
      message = '${l10n.updateCheckFailed}：${friendlyError(e, l10n)}';
    }
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }
}

/// 启动自动检查更新（首页首帧后触发）。
///
/// - 受 `auto_check_update` 开关与 24h 节流控制；
/// - 静默：无更新/失败只打日志，不打扰用户；
/// - 有更新 → 弹同一更新对话框。
Future<void> runAutoUpdateCheck(
  BuildContext context, {
  UpdateService? service,
}) async {
  final svc = service ?? UpdateService();
  try {
    if (!await svc.shouldAutoCheck()) return;
    if (!context.mounted) return;
    final info = await svc.checkForUpdate();
    await svc.markChecked();
    if (info == null || !context.mounted) return;
    await showUpdateAvailableDialog(context, info: info, service: svc);
  } catch (e) {
    debugPrint('[Update] auto check failed: $e');
  }
}

/// 更新提示对话框：展示版本号、更新说明、大小、发布时间。
///
/// `forceUpdate=true` 时不可点击外部/返回键关闭，且不提供「稍后」按钮。
Future<void> showUpdateAvailableDialog(
  BuildContext context, {
  required AndroidUpdateInfo info,
  UpdateService? service,
}) async {
  final svc = service ?? UpdateService();
  final confirmed = await showDialog<bool>(
    context: context,
    barrierDismissible: !info.forceUpdate,
    builder: (dialogContext) {
      final l10n = AppLocalizations.of(dialogContext);
      final theme = Theme.of(dialogContext);
      return PopScope(
        canPop: !info.forceUpdate,
        child: AlertDialog(
          title: Text(l10n.updateAvailableTitle),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  l10n.updateVersionLabel(info.versionName),
                  style: theme.textTheme.titleSmall,
                ),
                const SizedBox(height: AppSpacing.sm),
                _buildMetaRow(
                  theme,
                  l10n.updateSizeLabel,
                  _formatBytes(info.apk.size),
                ),
                if (info.pubDate != null)
                  _buildMetaRow(
                    theme,
                    l10n.updatePubDateLabel,
                    _formatDate(info.pubDate!),
                  ),
                if (info.notes.trim().isNotEmpty) ...<Widget>[
                  const SizedBox(height: AppSpacing.sm),
                  Text(
                    l10n.updateNotesLabel,
                    style: theme.textTheme.labelLarge,
                  ),
                  const SizedBox(height: AppSpacing.xs),
                  SelectableText(
                    info.notes.trim(),
                    style: theme.textTheme.bodySmall?.copyWith(height: 1.5),
                  ),
                ],
                if (info.forceUpdate) ...<Widget>[
                  const SizedBox(height: AppSpacing.md),
                  Text(
                    l10n.updateForceNotice,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.error,
                    ),
                  ),
                ],
              ],
            ),
          ),
          actions: <Widget>[
            if (!info.forceUpdate)
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(false),
                child: Text(l10n.updateLater),
              ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text(l10n.updateNow),
            ),
          ],
        ),
      );
    },
  );
  if (confirmed != true || !context.mounted) return;
  await startUpdateFlow(context, info: info, service: svc);
}

/// 执行更新流程：权限检查 → 下载进度对话框 → 拉起系统安装界面。
Future<void> startUpdateFlow(
  BuildContext context, {
  required AndroidUpdateInfo info,
  UpdateService? service,
}) async {
  final l10n = AppLocalizations.of(context);
  final svc = service ?? UpdateService();
  final navigator = Navigator.of(context, rootNavigator: true);

  final allowed = await svc.canInstall();
  if (!allowed) {
    final granted = await svc.requestInstallPermission();
    if (!context.mounted) return;
    if (!granted) {
      await showDialog<void>(
        context: context,
        builder: (dialogContext) {
          final dialogL10n = AppLocalizations.of(dialogContext);
          return AlertDialog(
            title: Text(dialogL10n.updateInstallPermissionTitle),
            content: Text(dialogL10n.updateInstallPermissionMessage),
            actions: <Widget>[
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: Text(dialogL10n.confirm),
              ),
            ],
          );
        },
      );
      return;
    }
  }

  svc.resetProgress();
  var dialogOpen = true;
  unawaited(showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _DownloadProgressDialog(progress: svc.progress),
  ).whenComplete(() => dialogOpen = false));

  var launched = false;
  Object? failure;
  try {
    launched = await svc.downloadAndInstall(
      url: info.apk.url,
      sha256: info.apk.sha256,
      size: info.apk.size,
      signingCertSha256: info.apk.signingCertSha256,
    );
  } catch (e) {
    failure = e;
  }

  if (dialogOpen && navigator.mounted) {
    navigator.pop();
    dialogOpen = false;
  }
  svc.resetProgress();

  if (!context.mounted) return;
  if (failure != null) {
    debugPrint('[Update] download/install failed: $failure');
    final message = failure is UpdateException
        ? failure.localizedMessage(l10n)
        : '${l10n.updateDownloadFailed}：${friendlyError(failure, l10n)}';
    await showDialog<void>(
      context: context,
      builder: (dialogContext) {
        final dialogL10n = AppLocalizations.of(dialogContext);
        return AlertDialog(
          title: Text(dialogL10n.updateDownloadFailed),
          content: Text(message),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(dialogL10n.confirm),
            ),
          ],
        );
      },
    );
    return;
  }

  final messenger = ScaffoldMessenger.of(context);
  if (!launched) {
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(l10n.updateNativeUnavailable)));
    return;
  }
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(l10n.updateDownloadLaunched)));
}

Widget _buildMetaRow(ThemeData theme, String label, String value) {
  return Padding(
    padding: const EdgeInsets.only(bottom: 4),
    child: Row(
      children: <Widget>[
        Text(
          '$label：',
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
        Expanded(
          child: Text(value, style: theme.textTheme.bodySmall),
        ),
      ],
    ),
  );
}

String _formatBytes(int bytes) {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) {
    return '${(bytes / 1024).toStringAsFixed(1)} KB';
  }
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}

String _formatDate(DateTime date) {
  final local = date.toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${local.year}-${two(local.month)}-${two(local.day)}';
}

/// 下载进度对话框（不可取消）：百分比来自原生 `updateProgress` 回调。
class _DownloadProgressDialog extends StatelessWidget {
  const _DownloadProgressDialog({required this.progress});

  final ValueNotifier<double?> progress;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PopScope(
      canPop: false,
      child: AlertDialog(
        title: Text(l10n.updateDownloadingTitle),
        content: ValueListenableBuilder<double?>(
          valueListenable: progress,
          builder: (context, value, _) {
            final int? percent =
                value == null ? null : (value * 100).clamp(0, 100).round();
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                LinearProgressIndicator(value: value),
                const SizedBox(height: AppSpacing.sm),
                Text(
                  percent == null
                      ? l10n.updateDownloadPreparing
                      : l10n.updateDownloadingPercent(percent),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
