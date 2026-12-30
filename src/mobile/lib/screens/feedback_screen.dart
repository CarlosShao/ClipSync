import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../l10n/app_localizations.dart';
import '../services/app_exception.dart';
import '../services/feedback_api_service.dart';
import '../theme/app_theme.dart';
import '../widgets/common/app_card.dart';
import '../widgets/common/section_divider.dart';

/// 意见反馈页（T5，规格 §2.2）。
///
/// - 分类：feature / bug / performance / ui / other；
/// - 标题必填 ≤200、详细描述必填 ≤5000、联系方式可选 ≤200；
/// - 可选图片附件：最多 5 张，单张 ≤8MB，总计 ≤20MB，转
///   `data:image/...;base64,...` 随 `POST /api/feedback` 提交；
/// - 提交成功展示可复制的 GitHub Issue 链接（如有返回 `githubIssueUrl`）。
class FeedbackScreen extends StatefulWidget {
  const FeedbackScreen({super.key});

  @override
  State<FeedbackScreen> createState() => _FeedbackScreenState();
}

class _FeedbackScreenState extends State<FeedbackScreen> {
  static const int _maxTitleLength = 200;
  static const int _maxContentLength = 5000;
  static const int _maxContactLength = 200;
  static const int _maxAttachments = 5;
  static const int _maxAttachmentBytes = 8 * 1024 * 1024;
  static const int _maxTotalAttachmentBytes = 20 * 1024 * 1024;

  static const List<String> _categories = <String>[
    'feature',
    'bug',
    'performance',
    'ui',
    'other',
  ];

  final FeedbackApiService _service = FeedbackApiService();
  final ImagePicker _picker = ImagePicker();
  final TextEditingController _titleController = TextEditingController();
  final TextEditingController _contentController = TextEditingController();
  final TextEditingController _contactController = TextEditingController();

  String _category = 'feature';
  final List<_PickedAttachment> _attachments = <_PickedAttachment>[];
  bool _isSubmitting = false;

  @override
  void dispose() {
    _titleController.dispose();
    _contentController.dispose();
    _contactController.dispose();
    super.dispose();
  }

  String _categoryLabel(AppLocalizations l10n, String value) {
    switch (value) {
      case 'feature':
        return l10n.feedbackCategoryFeature;
      case 'bug':
        return l10n.feedbackCategoryBug;
      case 'performance':
        return l10n.feedbackCategoryPerformance;
      case 'ui':
        return l10n.feedbackCategoryUi;
      case 'other':
      default:
        return l10n.feedbackCategoryOther;
    }
  }

  void _showSnack(ScaffoldMessengerState messenger, String message) {
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  /// 根据文件名/字节魔数识别 MIME（服务端白名单：png / jpeg / webp）。
  static String? _detectMime(String name, Uint8List bytes) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';

    // 文件名无扩展名（如部分相册临时文件）时按魔数兜底
    if (bytes.length >= 12) {
      if (bytes[0] == 0x89 &&
          bytes[1] == 0x50 &&
          bytes[2] == 0x4E &&
          bytes[3] == 0x47) {
        return 'image/png';
      }
      if (bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF) {
        return 'image/jpeg';
      }
      if (bytes[0] == 0x52 &&
          bytes[1] == 0x49 &&
          bytes[2] == 0x46 &&
          bytes[3] == 0x46 &&
          bytes[8] == 0x57 &&
          bytes[9] == 0x45 &&
          bytes[10] == 0x42 &&
          bytes[11] == 0x50) {
        return 'image/webp';
      }
    }
    return null;
  }

  Future<void> _pickImages() async {
    if (_isSubmitting) return;
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final picked = await _picker.pickMultiImage(imageQuality: 85);
      if (picked.isEmpty || !mounted) return;

      var totalBytes = _attachments.fold<int>(0, (sum, a) => sum + a.bytes.length);
      final added = <_PickedAttachment>[];
      var skippedTooMany = false;
      var skippedTooLarge = false;
      var skippedTotal = false;
      var skippedUnsupported = false;

      for (final file in picked) {
        if (_attachments.length + added.length >= _maxAttachments) {
          skippedTooMany = true;
          continue;
        }
        final bytes = await file.readAsBytes();
        if (bytes.length > _maxAttachmentBytes) {
          skippedTooLarge = true;
          continue;
        }
        if (totalBytes + bytes.length > _maxTotalAttachmentBytes) {
          skippedTotal = true;
          continue;
        }
        final mime = _detectMime(file.name, bytes);
        if (mime == null) {
          skippedUnsupported = true;
          continue;
        }
        added.add(_PickedAttachment(
          name: file.name.isEmpty ? 'image' : file.name,
          mimeType: mime,
          bytes: bytes,
        ));
        totalBytes += bytes.length;
      }

      if (!mounted) return;
      if (added.isNotEmpty) {
        setState(() => _attachments.addAll(added));
      }
      if (skippedTooMany) {
        _showSnack(messenger, l10n.feedbackMaxAttachments);
      } else if (skippedTooLarge) {
        _showSnack(messenger, l10n.feedbackAttachmentTooLarge);
      } else if (skippedTotal) {
        _showSnack(messenger, l10n.feedbackAttachmentsTotalTooLarge);
      } else if (skippedUnsupported) {
        _showSnack(messenger, l10n.feedbackAttachmentUnsupported);
      }
    } catch (e) {
      debugPrint('[Feedback] pick images failed: $e');
      if (!mounted) return;
      _showSnack(messenger, l10n.feedbackPickImageFailed);
    }
  }

  Future<void> _submit() async {
    if (_isSubmitting) return;
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);

    final title = _titleController.text.trim();
    final content = _contentController.text.trim();
    final contact = _contactController.text.trim();

    if (title.isEmpty) {
      _showSnack(messenger, l10n.feedbackTitleRequired);
      return;
    }
    if (title.length > _maxTitleLength) {
      _showSnack(messenger, l10n.feedbackTitleTooLong);
      return;
    }
    if (content.isEmpty) {
      _showSnack(messenger, l10n.feedbackContentRequired);
      return;
    }
    if (content.length > _maxContentLength) {
      _showSnack(messenger, l10n.feedbackContentTooLong);
      return;
    }
    if (contact.length > _maxContactLength) {
      _showSnack(messenger, l10n.feedbackContactTooLong);
      return;
    }

    setState(() => _isSubmitting = true);
    try {
      String? appVersion;
      try {
        final pkg = await PackageInfo.fromPlatform();
        appVersion = pkg.version;
      } catch (_) {
        // 版本信息可选，读取失败不阻塞提交
      }
      final platform = Platform.isAndroid
          ? 'android'
          : (Platform.isIOS ? 'ios' : Platform.operatingSystem);

      final result = await _service.submitFeedback(
        title: title,
        category: _category,
        content: content,
        contact: contact.isEmpty ? null : contact,
        appVersion: appVersion,
        platform: platform,
        attachments: _attachments
            .map((a) => a.toFeedbackAttachment())
            .toList(growable: false),
      );
      if (!mounted) return;
      setState(() => _isSubmitting = false);
      await _showSuccessDialog(result);
    } catch (e) {
      debugPrint('[Feedback] submit failed: $e');
      if (!mounted) return;
      setState(() => _isSubmitting = false);
      _showSnack(messenger, friendlyError(e, l10n));
    }
  }

  Future<void> _showSuccessDialog(FeedbackSubmitResult result) async {
    final link = result.githubIssueUrl;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) {
        final dialogL10n = AppLocalizations.of(dialogContext);
        final theme = Theme.of(dialogContext);
        return AlertDialog(
          title: Text(dialogL10n.feedbackSuccessTitle),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(dialogL10n.feedbackSuccessMessage),
                if (link != null) ...<Widget>[
                  const SizedBox(height: AppSpacing.md),
                  Text(
                    dialogL10n.feedbackGithubSynced,
                    style: theme.textTheme.labelLarge,
                  ),
                  const SizedBox(height: AppSpacing.xs),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Expanded(
                        child: SelectableText(
                          link,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.primary,
                          ),
                        ),
                      ),
                      IconButton(
                        icon: const Icon(Icons.copy_rounded, size: 18),
                        tooltip: dialogL10n.linkCopied,
                        onPressed: () async {
                          await Clipboard.setData(ClipboardData(text: link));
                          if (!dialogContext.mounted) return;
                          ScaffoldMessenger.of(dialogContext).showSnackBar(
                            SnackBar(content: Text(dialogL10n.linkCopied)),
                          );
                        },
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: Text(dialogL10n.confirm),
            ),
          ],
        );
      },
    );
    if (!mounted) return;
    Navigator.of(context).maybePop();
  }

  Widget _buildAttachmentTile(int index) {
    final l10n = AppLocalizations.of(context);
    final item = _attachments[index];
    return SizedBox(
      width: 76,
      height: 76,
      child: Stack(
        children: <Widget>[
          ClipRRect(
            borderRadius: AppShapesV2.brSm,
            child: Image.memory(
              item.bytes,
              width: 72,
              height: 72,
              fit: BoxFit.cover,
              gaplessPlayback: true,
            ),
          ),
          Positioned(
            top: 0,
            right: 0,
            child: Material(
              color: Theme.of(context).colorScheme.surface,
              shape: const CircleBorder(),
              child: InkWell(
                customBorder: const CircleBorder(),
                onTap: _isSubmitting
                    ? null
                    : () => setState(() => _attachments.removeAt(index)),
                child: Padding(
                  padding: const EdgeInsets.all(2),
                  child: Icon(
                    Icons.close,
                    size: 16,
                    semanticLabel: l10n.feedbackRemoveAttachment,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.feedbackPageTitle)),
      body: ListView(
        padding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.lg,
          vertical: AppSpacing.sm,
        ),
        children: <Widget>[
          SectionDivider(title: l10n.feedbackCategoryLabel),
          AppCard(
            surfaceTier: SurfaceTier.low,
            child: Wrap(
              spacing: AppSpacing.sm,
              runSpacing: AppSpacing.sm,
              children: _categories
                  .map(
                    (String value) => ChoiceChip(
                      label: Text(_categoryLabel(l10n, value)),
                      selected: _category == value,
                      onSelected: _isSubmitting
                          ? null
                          : (bool selected) {
                              if (selected) {
                                setState(() => _category = value);
                              }
                            },
                    ),
                  )
                  .toList(growable: false),
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          AppCard(
            surfaceTier: SurfaceTier.low,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                TextField(
                  controller: _titleController,
                  enabled: !_isSubmitting,
                  maxLength: _maxTitleLength,
                  textInputAction: TextInputAction.next,
                  decoration: InputDecoration(
                    labelText: l10n.feedbackTitleLabel,
                    hintText: l10n.feedbackTitleHint,
                  ),
                ),
                const SizedBox(height: AppSpacing.sm),
                TextField(
                  controller: _contentController,
                  enabled: !_isSubmitting,
                  maxLength: _maxContentLength,
                  minLines: 6,
                  maxLines: 12,
                  decoration: InputDecoration(
                    labelText: l10n.feedbackContentLabel,
                    hintText: l10n.feedbackContentHint,
                    alignLabelWithHint: true,
                  ),
                ),
                const SizedBox(height: AppSpacing.sm),
                TextField(
                  controller: _contactController,
                  enabled: !_isSubmitting,
                  maxLength: _maxContactLength,
                  decoration: InputDecoration(
                    labelText: l10n.feedbackContactLabel,
                    hintText: l10n.feedbackContactHint,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          AppCard(
            surfaceTier: SurfaceTier.low,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  l10n.feedbackAttachmentsLabel,
                  style: theme.textTheme.titleSmall,
                ),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  l10n.feedbackAttachmentHint,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                if (_attachments.isNotEmpty) ...<Widget>[
                  const SizedBox(height: AppSpacing.sm),
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.sm,
                    children: List<Widget>.generate(
                      _attachments.length,
                      _buildAttachmentTile,
                    ),
                  ),
                ],
                const SizedBox(height: AppSpacing.sm),
                OutlinedButton.icon(
                  onPressed: _isSubmitting || _attachments.length >= _maxAttachments
                      ? null
                      : _pickImages,
                  icon: const Icon(Icons.add_photo_alternate_outlined),
                  label: Text(l10n.feedbackAddImages),
                ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.lg),
          SizedBox(
            height: 48,
            child: FilledButton(
              onPressed: _isSubmitting ? null : _submit,
              child: _isSubmitting
                  ? Row(
                      mainAxisSize: MainAxisSize.min,
                      children: <Widget>[
                        const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        Text(l10n.feedbackSubmitting),
                      ],
                    )
                  : Text(l10n.feedbackSubmit),
            ),
          ),
          const SizedBox(height: AppSpacing.xl),
        ],
      ),
    );
  }
}

/// 已选择的图片附件（bytes + 预生成的 base64 dataURL）。
class _PickedAttachment {
  _PickedAttachment({
    required this.name,
    required this.mimeType,
    required this.bytes,
  }) : dataUrl = 'data:$mimeType;base64,${base64Encode(bytes)}';

  final String name;
  final String mimeType;
  final Uint8List bytes;
  final String dataUrl;

  FeedbackAttachment toFeedbackAttachment() => FeedbackAttachment(
        name: name,
        mimeType: mimeType,
        size: bytes.length,
        dataUrl: dataUrl,
      );
}
