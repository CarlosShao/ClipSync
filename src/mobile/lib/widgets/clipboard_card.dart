import 'dart:async';
import 'dart:ui' as ui;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'package:clipsync_mobile/l10n/app_localizations.dart';
import 'package:clipsync_mobile/models/clipboard_item.dart';
import 'package:clipsync_mobile/providers/clipboard_provider.dart';
import 'package:clipsync_mobile/services/app_exception.dart';
import 'package:clipsync_mobile/services/server_config.dart';
import 'package:clipsync_mobile/services/token_store.dart';
import 'package:clipsync_mobile/screens/clipboard/item_detail_screen.dart';
import 'package:clipsync_mobile/theme/app_theme.dart';
import 'package:clipsync_mobile/utils/external_link.dart';
import 'package:clipsync_mobile/utils/animations.dart';
import 'package:clipsync_mobile/utils/color_format.dart';
import 'package:clipsync_mobile/widgets/common/app_card.dart';
import 'package:clipsync_mobile/widgets/common/device_chip.dart';
import 'package:clipsync_mobile/widgets/common/mono_text.dart';
import 'package:clipsync_mobile/widgets/common/swipe_action_row.dart';
import 'package:clipsync_mobile/widgets/common/type_badge.dart';
import 'package:clipsync_mobile/widgets/favorites/collection_picker.dart';

/// 卡片左侧类型图标块 / 缩略图边长。
const double _kLeadingSize = 44.0;

/// 列表缩略图内存解码宽度。
const int _kThumbMemCacheWidth = 200;

/// 确认对话框内容摘要最大长度（字符）。
const int _kConfirmPreviewMaxChars = 60;

/// 更多菜单动作。
enum _CardAction { toggleFavorite, pin, setExpiry, archive, editTags, addToCollection, delete }

/// 剪贴板条目卡片 v2 (Obsidian)。
///
/// 遵循 Obsidian v2 / 5.2 规范：
/// - leading 44dp：类型专属预览形态
///   - text → 2 行文本预览或类型图标
///   - link → 链接图标或富链接预览
///   - image → 44dp 缩略图（cached_network_image，圆角 sm）
///   - file → 类型图标 + 文件名
///   - code → MonoText 等宽文本预览
/// - title 行：类型徽章 TypeBadge + 来源设备 DeviceChip + 状态点 + 相对时间
/// - subtitle：内容预览 2-3 行省略（代码/密码走 MonoText 语义）
/// - swipe：可选内建 [SwipeActionRow]（右滑收藏/左滑删除）或供外部包装
/// - 复制与长按菜单回调，保持与现有调用方（clipboard_screen）参数无缝兼容。
class ClipboardCard extends StatefulWidget {
  /// 创建剪贴板条目卡片。
  const ClipboardCard({
    required this.item,
    super.key,
    this.onTap,
    this.onCopy,
    this.enableSwipe = true,
    this.searchQuery,
  });

  /// 展示的剪贴板条目。
  final ClipboardItem item;

  /// 单击回调（由列表页决定去向）。
  final VoidCallback? onTap;

  /// 快捷复制回调。
  final VoidCallback? onCopy;

  /// 是否启用内建 SwipeActionRow（默认 true）。
  final bool enableSwipe;

  /// 当前搜索词（用于 OCR 命中片段高亮）。
  final String? searchQuery;

  @override
  State<ClipboardCard> createState() => _ClipboardCardState();
}

class _ClipboardCardState extends State<ClipboardCard> {
  final GlobalKey<PopupMenuButtonState<_CardAction>> _menuKey =
      GlobalKey<PopupMenuButtonState<_CardAction>>();

  bool _thumbFailed = false;
  ColorFormat _colorFormat = ColorFormat.hex;

  @override
  void initState() {
    super.initState();
    TokenStore.accessTokenNotifier.addListener(_onTokenChanged);
    if (TokenStore.cachedAccessToken == null && widget.item.isImage) {
      unawaited(TokenStore.getAccessToken());
    }
  }

  @override
  void didUpdateWidget(ClipboardCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.item.id != oldWidget.item.id) {
      _thumbFailed = false;
      _colorFormat = ColorFormat.hex;
      if (widget.item.isImage && TokenStore.cachedAccessToken == null) {
        unawaited(TokenStore.getAccessToken());
      }
    }
  }

  @override
  void dispose() {
    TokenStore.accessTokenNotifier.removeListener(_onTokenChanged);
    super.dispose();
  }

  void _onTokenChanged() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);

    final Widget card = Semantics(
      label: l10n.clipboardCardSemantics(_typeLabel(l10n), _previewText),
      button: true,
      child: AppCard(
        onTap: widget.onTap,
        onLongPress: _showContextMenu,
        padding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.lg,
          vertical: AppSpacing.md,
        ),
        surfaceTier: SurfaceTier.low,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            _buildLeading(theme),
            const SizedBox(width: AppSpacing.md),
            Expanded(child: _buildContent(theme)),
            const SizedBox(width: AppSpacing.xs),
            _buildMoreButton(theme),
          ],
        ),
      ),
    );

    if (!widget.enableSwipe) {
      return card;
    }

    return SwipeActionRow(
      onSwipeRight: () => unawaited(_toggleFavorite()),
      onSwipeLeft: () => unawaited(_deleteWithConfirm()),
      child: card,
    );
  }

  String _typeLabel(AppLocalizations l10n) {
    switch (widget.item.contentType) {
      case 'text':
        return l10n.typeText;
      case 'image':
        return l10n.typeImage;
      case 'link':
        return l10n.typeLink;
      case 'file':
        return l10n.typeFile;
      case 'code':
        return l10n.typeCode;
      default:
        return widget.item.contentType;
    }
  }

  /// 中间内容列：TypeBadge + DeviceChip + 相对时间 / 预览内容 / 标签
  Widget _buildContent(ThemeData theme) {
    final ColorScheme scheme = theme.colorScheme;
    final TextTheme textTheme = theme.textTheme;
    final AppLocalizations l10n = AppLocalizations.of(context);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: AppSpacing.xs,
          runSpacing: 2,
          children: <Widget>[
            TypeBadge(contentType: widget.item.contentType),
            if (widget.item.sourceDevice?.name != null)
              DeviceChip(
                deviceName: widget.item.sourceDevice!.name!,
                platform: widget.item.sourceDevice?.platform,
              ),
            if (widget.item.isFavorite)
              Icon(Icons.star_rounded, size: 14, color: _warningColor(theme)),
            if (widget.item.isPinned)
              Icon(Icons.push_pin_rounded, size: 12, color: _warningColor(theme)),
            if (widget.item.isExpired)
              _buildBadge(l10n.expiredBadge, scheme.error),
            if (_expiringSoon != null)
              _ExpiryCountdownBadge(expiresAt: _expiringSoon!),
            if (widget.item.isArchived)
              _buildBadge(l10n.archivedBadge, scheme.onSurfaceVariant),
            Text(
              _formatRelativeTime(l10n, widget.item.createdAt),
              style: textTheme.labelSmall?.copyWith(
                color: scheme.onSurfaceVariant,
                fontSize: 11,
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.xs),
        _buildPrivacyAware(theme, _buildPreviewWidget(theme)),
        if (_colorValue != null) ...<Widget>[
          const SizedBox(height: AppSpacing.xs),
          _buildColorFormats(theme, _colorValue!),
        ],
        if (_shouldShowOcr) ...<Widget>[
          const SizedBox(height: AppSpacing.xs),
          _buildPrivacyAware(theme, _buildOcrSummary(theme)),
        ],
        if (widget.item.tags.isNotEmpty) ...<Widget>[
          const SizedBox(height: AppSpacing.sm),
          ClipboardTagChips(tags: widget.item.tags),
        ],
      ],
    );
  }

  Widget _buildPreviewWidget(ThemeData theme) {
    final ColorScheme scheme = theme.colorScheme;
    final TextTheme textTheme = theme.textTheme;

    if (widget.item.isProtected) {
      return MonoText(
        widget.item.contentPreview,
        isMasked: true,
        style: textTheme.bodyMedium?.copyWith(
          color: AppColorsV2.secureAccent,
          letterSpacing: 2.0,
        ),
        maxLines: 2,
      );
    }

    if (widget.item.isCode) {
      return MonoText(
        _previewText,
        style: textTheme.bodyMedium?.copyWith(
          color: scheme.onSurface,
          fontSize: 13,
        ),
        maxLines: 3,
        overflow: TextOverflow.ellipsis,
      );
    }

    final Uri? link = _parsedLink;
    if (link != null) {
      return _buildLinkDetails(theme, link);
    }

    return Text(
      _previewText,
      style: textTheme.bodyMedium?.copyWith(
        color: scheme.onSurface,
        height: 1.3,
      ),
      maxLines: 3,
      overflow: TextOverflow.ellipsis,
    );
  }

  /// 左侧 44dp 类型专属预览形态
  Widget _buildLeading(ThemeData theme) {
    final Color? colorValue = _colorValue;
    if (colorValue != null) {
      return Container(
        key: const ValueKey<String>('color-swatch'),
        width: _kLeadingSize,
        height: _kLeadingSize,
        decoration: BoxDecoration(
          color: colorValue,
          borderRadius: BorderRadius.circular(AppShapesV2.sm),
          border: Border.all(color: theme.colorScheme.outlineVariant),
        ),
        alignment: Alignment.center,
        child: Icon(
          Icons.palette_outlined,
          size: 20,
          color: colorSwatchForeground(colorValue),
        ),
      );
    }
    if (widget.item.isImage) {
      return _buildThumb(theme);
    }
    return _buildTypeBlock(theme);
  }

  Widget _buildThumb(ThemeData theme) {
    final String? token = TokenStore.cachedAccessToken;
    final Map<String, String>? headers = (token != null && token.isNotEmpty)
        ? <String, String>{'Authorization': 'Bearer $token'}
        : null;
    if (headers == null || _thumbFailed) {
      return _buildTypeBlock(theme);
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(AppShapesV2.sm),
      child: SizedBox(
        width: _kLeadingSize,
        height: _kLeadingSize,
        child: CachedNetworkImage(
          key: ValueKey<String>(
            'thumb_${widget.item.id}_${widget.item.updatedAt?.millisecondsSinceEpoch ?? widget.item.createdAt.millisecondsSinceEpoch}',
          ),
          imageUrl: '${ServerConfig.baseUrl}/api/media/${widget.item.id}/preview',
          httpHeaders: headers,
          fit: BoxFit.cover,
          memCacheWidth: _kThumbMemCacheWidth,
          fadeInDuration: AppMotionV2.fast,
          placeholder: (BuildContext context, String url) {
            return Container(color: theme.colorScheme.surfaceContainerHigh);
          },
          errorWidget: (BuildContext context, String url, Object error) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (mounted && !_thumbFailed) {
                setState(() => _thumbFailed = true);
              }
            });
            return _buildTypeBlock(theme);
          },
        ),
      ),
    );
  }

  Widget _buildTypeBlock(ThemeData theme) {
    final bool isDark = theme.brightness == Brightness.dark;
    final Color color = AppColorsV2.getColorForType(widget.item.contentType, isDark);

    return Container(
      width: _kLeadingSize,
      height: _kLeadingSize,
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(AppShapesV2.sm),
      ),
      alignment: Alignment.center,
      child: Icon(_typeIcon(widget.item.contentType), size: 22, color: color),
    );
  }

  Widget _buildMoreButton(ThemeData theme) {
    return PopupMenuButton<_CardAction>(
      key: _menuKey,
      tooltip: AppLocalizations.of(context).moreActions,
      icon: Icon(Icons.more_vert, size: 20, color: theme.colorScheme.onSurfaceVariant),
      constraints: const BoxConstraints(minWidth: 200),
      onSelected: _onMenuSelected,
      itemBuilder: (BuildContext context) => _buildMenuItems(theme),
    );
  }

  List<PopupMenuEntry<_CardAction>> _buildMenuItems(ThemeData theme) {
    final ColorScheme scheme = theme.colorScheme;
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool favorite = widget.item.isFavorite;
    final bool pinned = widget.item.isPinned;
    final bool archived = widget.item.isArchived;

    return <PopupMenuEntry<_CardAction>>[
      PopupMenuItem<_CardAction>(
        value: _CardAction.toggleFavorite,
        child: Row(
          children: <Widget>[
            Icon(
              favorite ? Icons.star_border : Icons.star,
              size: 18,
              color: favorite ? scheme.onSurfaceVariant : _warningColor(theme),
            ),
            const SizedBox(width: AppSpacing.sm),
            Text(favorite ? l10n.unfavorite : l10n.favorite),
          ],
        ),
      ),
      PopupMenuItem<_CardAction>(
        value: _CardAction.pin,
        child: Row(
          children: <Widget>[
            Icon(
              pinned ? Icons.push_pin : Icons.push_pin_outlined,
              size: 18,
              color: pinned ? _warningColor(theme) : scheme.onSurfaceVariant,
            ),
            const SizedBox(width: AppSpacing.sm),
            Text(l10n.pinToTop),
          ],
        ),
      ),
      PopupMenuItem<_CardAction>(
        value: _CardAction.setExpiry,
        child: Row(
          children: <Widget>[
            Icon(Icons.schedule_outlined, size: 18, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Text(l10n.setExpiry),
          ],
        ),
      ),
      PopupMenuItem<_CardAction>(
        value: _CardAction.archive,
        child: Row(
          children: <Widget>[
            Icon(
              archived ? Icons.unarchive_outlined : Icons.archive_outlined,
              size: 18,
              color: scheme.onSurfaceVariant,
            ),
            const SizedBox(width: AppSpacing.sm),
            Text(archived ? l10n.unarchive : l10n.archive),
          ],
        ),
      ),
      PopupMenuItem<_CardAction>(
        value: _CardAction.editTags,
        child: Row(
          children: <Widget>[
            Icon(Icons.label_outline, size: 18, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Text(l10n.editTags),
          ],
        ),
      ),
      PopupMenuItem<_CardAction>(
        value: _CardAction.addToCollection,
        child: Row(
          children: <Widget>[
            Icon(Icons.drive_file_move_outlined, size: 18, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Text(l10n.addToCollection),
          ],
        ),
      ),
      const PopupMenuDivider(),
      PopupMenuItem<_CardAction>(
        value: _CardAction.delete,
        child: Row(
          children: <Widget>[
            Icon(Icons.delete_outline, size: 18, color: scheme.error),
            const SizedBox(width: AppSpacing.sm),
            Text(l10n.delete, style: TextStyle(color: scheme.error)),
          ],
        ),
      ),
    ];
  }

  void _showContextMenu() {
    _menuKey.currentState?.showButtonMenu();
  }

  void _onMenuSelected(_CardAction action) {
    switch (action) {
      case _CardAction.toggleFavorite:
        unawaited(_toggleFavorite());
      case _CardAction.pin:
        unawaited(_togglePin());
      case _CardAction.setExpiry:
        unawaited(_setExpiryFlow());
      case _CardAction.archive:
        unawaited(_toggleArchive());
      case _CardAction.editTags:
        unawaited(_editTagsFlow());
      case _CardAction.addToCollection:
        unawaited(
          addItemToCollectionFlow(context, itemId: widget.item.id),
        );
      case _CardAction.delete:
        unawaited(_deleteWithConfirm());
    }
  }

  Future<void> _toggleFavorite() async {
    final ClipboardProvider provider = context.read<ClipboardProvider>();
    final String? token = await TokenStore.getAccessToken();
    await provider.toggleFavorite(token, widget.item.id);
  }

  Future<void> _togglePin() async {
    final ClipboardProvider provider = context.read<ClipboardProvider>();
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool wasPinned = widget.item.isPinned;
    final String? token = await TokenStore.getAccessToken();
    try {
      await provider.setPinned(token, widget.item.id, !wasPinned);
      messenger.showSnackBar(
        SnackBar(
          content: Text(wasPinned ? l10n.unpinSuccess : l10n.pinSuccess),
          duration: const Duration(seconds: 2),
        ),
      );
    } on Exception catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyError(e, l10n))));
    }
  }

  Future<void> _setExpiryFlow() async {
    final ClipboardProvider provider = context.read<ClipboardProvider>();
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);
    final ExpiryChoice? choice = await showExpiryPickerDialog(context);
    if (choice == null || !mounted) {
      return;
    }
    final String? token = await TokenStore.getAccessToken();
    try {
      await provider.setExpiry(token, widget.item.id, choice.expiresAt);
      messenger.showSnackBar(
        SnackBar(
          content: Text(l10n.expirySet),
          duration: const Duration(seconds: 2),
        ),
      );
    } on Exception catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyError(e, l10n))));
    }
  }

  Future<void> _toggleArchive() async {
    final ClipboardProvider provider = context.read<ClipboardProvider>();
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool willArchive = !widget.item.isArchived;
    final String? token = await TokenStore.getAccessToken();
    try {
      await provider.setArchived(token, widget.item.id, willArchive);
      if (willArchive) {
        messenger.showSnackBar(
          SnackBar(
            content: Text(l10n.archivedBadge),
            duration: const Duration(seconds: 2),
          ),
        );
      }
    } on Exception catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyError(e, l10n))));
    }
  }

  Future<void> _editTagsFlow() async {
    final ClipboardProvider provider = context.read<ClipboardProvider>();
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);
    final List<String>? tags =
        await showTagsEditorDialog(context, initialTags: widget.item.tags);
    if (tags == null || !mounted) {
      return;
    }
    final String? token = await TokenStore.getAccessToken();
    try {
      await provider.updateTags(token, widget.item.id, tags);
      messenger.showSnackBar(
        SnackBar(
          content: Text(l10n.tagsSaved),
          duration: const Duration(seconds: 2),
        ),
      );
    } on Exception catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyError(e, l10n))));
    }
  }

  Future<void> _deleteWithConfirm() async {
    final ClipboardProvider provider = context.read<ClipboardProvider>();
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool confirmed = await _confirmDelete();
    if (!confirmed || !mounted) {
      return;
    }
    final String? token = await TokenStore.getAccessToken();
    await provider.deleteItem(token, widget.item.id);
    final bool removed = !provider.items.any((ClipboardItem e) => e.id == widget.item.id);
    messenger.showSnackBar(
      SnackBar(
        content: Text(removed ? l10n.deleted : l10n.deleteFailed),
        duration: const Duration(seconds: 2),
      ),
    );
  }

  Future<bool> _confirmDelete() async {
    final ColorScheme scheme = Theme.of(context).colorScheme;
    final AppLocalizations l10n = AppLocalizations.of(context);
    final bool? confirmed = await showDialog<bool>(
      context: context,
      builder: (BuildContext dialogContext) => AlertDialog(
        title: Text(l10n.deleteConfirmTitle),
        content: Text(l10n.deleteConfirmMessage(_confirmPreviewText)),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.cancel),
          ),
          TextButton(
            style: TextButton.styleFrom(foregroundColor: scheme.error),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.delete),
          ),
        ],
      ),
    );
    return confirmed ?? false;
  }

  DateTime? get _expiringSoon {
    final DateTime? expiry = widget.item.expiresAt;
    if (expiry == null) return null;
    final Duration diff = expiry.difference(DateTime.now());
    return diff > Duration.zero && diff <= const Duration(minutes: 10)
        ? expiry
        : null;
  }

  Color? get _colorValue {
    if (widget.item.isImage || widget.item.isFile) return null;
    return tryParseCssColor(widget.item.contentPreview);
  }

  Uri? get _parsedLink {
    if (widget.item.isImage || widget.item.isFile) return null;
    final String text = widget.item.contentPreview.trim();
    if (text.isEmpty || text.contains(RegExp(r'\s'))) return null;
    if (!text.toLowerCase().startsWith('http://') &&
        !text.toLowerCase().startsWith('https://')) {
      return null;
    }
    final Uri? uri = Uri.tryParse(text);
    if (uri == null || uri.host.isEmpty) return null;
    return uri;
  }

  bool get _shouldShowOcr =>
      widget.item.isImage && widget.item.ocrText.trim().isNotEmpty;

  Widget _buildPrivacyAware(ThemeData theme, Widget child) {
    return ValueListenableBuilder<bool>(
      valueListenable: ClipboardProvider.privacyVeilListenable,
      builder: (context, veilOn, _) {
        final bool reduceMotion = MediaQuery.disableAnimationsOf(context);
        return TweenAnimationBuilder<double>(
          tween: Tween<double>(begin: 0, end: veilOn ? 1 : 0),
          duration: reduceMotion ? Duration.zero : AppMotionV2.normal,
          builder: (context, t, child) {
            if (t <= 0.001) return child!;
            return ImageFiltered(
              imageFilter: ui.ImageFilter.blur(
                sigmaX: 6 * t,
                sigmaY: 6 * t,
              ),
              child: Opacity(opacity: 1 - 0.25 * t, child: child),
            );
          },
          child: child,
        );
      },
    );
  }

  Widget _buildLinkDetails(ThemeData theme, Uri uri) {
    final ColorScheme scheme = theme.colorScheme;
    final String pathQuery =
        '${uri.path.isEmpty ? '' : uri.path}${uri.hasQuery ? '?${uri.query}' : ''}';
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: <Widget>[
        Expanded(
          child: Text.rich(
            TextSpan(
              children: <TextSpan>[
                TextSpan(
                  text: uri.host,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: scheme.onSurface,
                  ),
                ),
                if (pathQuery.isNotEmpty)
                  TextSpan(
                    text: pathQuery,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
              ],
            ),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
          ),
        ),
        IconButton(
          key: const ValueKey<String>('open-link-button'),
          visualDensity: VisualDensity.compact,
          tooltip: AppLocalizations.of(context).open,
          onPressed: _openLinkDetail,
          icon: const Icon(Icons.open_in_new_rounded, size: 18),
          color: scheme.primary,
        ),
      ],
    );
  }

  void _openLinkDetail() {
    final String url = widget.item.contentPreview.trim();
    unawaited(() async {
      final bool opened = await ExternalLinkOpener.open(url);
      if (opened || !mounted) return;
      await Navigator.of(context).push<void>(
        AppMotion.detailRoute<void>(
          builder: (_) => ItemDetailScreen(item: widget.item),
        ),
      );
    }());
  }

  Widget _buildColorFormats(ThemeData theme, Color color) {
    final ColorScheme scheme = theme.colorScheme;
    final String formatted = formatColorValue(color, _colorFormat);
    return Wrap(
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: AppSpacing.xs,
      runSpacing: 4,
      children: <Widget>[
        for (final ColorFormat format in ColorFormat.values)
          InkWell(
            key: ValueKey<String>('color-chip-${format.name}'),
            borderRadius: BorderRadius.circular(AppShapesV2.pill),
            onTap: () {
              setState(() => _colorFormat = format);
            },
            onLongPress: () => unawaited(_copyColorValue(color, format)),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              decoration: BoxDecoration(
                color: _colorFormat == format
                    ? scheme.primaryContainer
                    : scheme.surfaceContainerHigh,
                borderRadius: BorderRadius.circular(AppShapesV2.pill),
              ),
              child: Text(
                format.name.toUpperCase(),
                style: theme.textTheme.labelSmall?.copyWith(
                  fontSize: 10,
                  fontWeight: FontWeight.w600,
                  color: _colorFormat == format
                      ? scheme.onPrimaryContainer
                      : scheme.onSurfaceVariant,
                ),
              ),
            ),
          ),
        InkWell(
          key: const ValueKey<String>('color-formatted-value'),
          onTap: () => unawaited(_copyColorValue(color, _colorFormat)),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
            child: Text(
              formatted,
              style: theme.textTheme.labelSmall?.copyWith(
                fontWeight: FontWeight.w600,
                color: scheme.primary,
              ),
            ),
          ),
        ),
      ],
    );
  }

  Future<void> _copyColorValue(Color color, ColorFormat format) async {
    await Clipboard.setData(ClipboardData(text: formatColorValue(color, format)));
    if (mounted) {
      final l10n = AppLocalizations.of(context);
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(l10n.copied)));
    }
  }

  Widget _buildOcrSummary(ThemeData theme) {
    final String ocr = widget.item.ocrText.trim();
    final String query = widget.searchQuery?.trim() ?? '';
    final bool matches = query.isNotEmpty &&
        ocr.toLowerCase().contains(query.toLowerCase());
    final baseStyle = theme.textTheme.labelSmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    return InkWell(
      key: const ValueKey<String>('ocr-summary'),
      onTap: () => unawaited(_copyOcrText(ocr)),
      child: Text.rich(
        TextSpan(
          children: <TextSpan>[
            TextSpan(text: AppLocalizations.of(context).ocrInImage, style: baseStyle),
            ...buildQueryHighlightSpans(
              ocr,
              matches ? query : null,
              baseStyle,
              baseStyle?.copyWith(
                backgroundColor: theme.colorScheme.primaryContainer,
                color: theme.colorScheme.onPrimaryContainer,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
    );
  }

  Future<void> _copyOcrText(String ocr) async {
    await Clipboard.setData(ClipboardData(text: ocr));
    if (mounted) {
      final l10n = AppLocalizations.of(context);
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(l10n.copied)));
    }
  }

  String get _previewText {
    final ClipboardItem item = widget.item;
    final AppLocalizations l10n = AppLocalizations.of(context);
    if (item.isFile) {
      return item.fileName ?? l10n.placeholderFile;
    }
    final String preview = item.contentPreview.trim();
    if (preview.isEmpty) {
      return item.isImage ? l10n.placeholderImage : l10n.placeholderEmpty;
    }
    return preview;
  }

  String get _confirmPreviewText {
    final String flat = _previewText.replaceAll(RegExp(r'\s+'), ' ').trim();
    if (flat.isEmpty) {
      return _typeLabel(AppLocalizations.of(context));
    }
    if (flat.length <= _kConfirmPreviewMaxChars) {
      return flat;
    }
    return '…';
  }

  IconData _typeIcon(String contentType) {
    return switch (contentType.toLowerCase().trim()) {
      'image' => Icons.image_outlined,
      'link' => Icons.link_rounded,
      'file' => Icons.insert_drive_file_outlined,
      'code' => Icons.code_rounded,
      _ => Icons.subject_rounded,
    };
  }

  Color _warningColor(ThemeData theme) =>
      theme.brightness == Brightness.dark ? AppColors.warningDark : AppColors.warning;

  Widget _buildBadge(String label, Color color) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(AppShapesV2.sm),
      ),
      child: Text(
        label,
        style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: color,
              fontSize: 10,
              fontWeight: FontWeight.w600,
            ),
      ),
    );
  }

  String _formatRelativeTime(AppLocalizations l10n, DateTime time) {
    final Duration diff = DateTime.now().difference(time);
    if (diff.inMinutes < 1) {
      return l10n.relJustNow;
    }
    if (diff.inMinutes < 60) {
      return l10n.relMinutesAgo(diff.inMinutes);
    }
    if (diff.inHours < 24) {
      return l10n.relHoursAgo(diff.inHours);
    }
    if (diff.inDays < 7) {
      return l10n.relDaysAgo(diff.inDays);
    }
    return l10n.relDateMD(time.month, time.day);
  }
}

/// 搜索词高亮分片（纯 TextSpan，大小写不敏感，无 HTML 注入面）。
List<TextSpan> buildQueryHighlightSpans(
  String text,
  String? query,
  TextStyle? normalStyle,
  TextStyle? highlightStyle,
) {
  final String q = query?.trim() ?? '';
  if (q.isEmpty) return <TextSpan>[TextSpan(text: text, style: normalStyle)];
  final String lowerText = text.toLowerCase();
  final String lowerQ = q.toLowerCase();
  final List<TextSpan> spans = <TextSpan>[];
  int start = 0;
  while (start <= text.length) {
    final int idx = lowerText.indexOf(lowerQ, start);
    if (idx < 0) {
      spans.add(TextSpan(text: text.substring(start), style: normalStyle));
      break;
    }
    if (idx > start) {
      spans.add(TextSpan(text: text.substring(start, idx), style: normalStyle));
    }
    spans.add(TextSpan(
      text: text.substring(idx, idx + q.length),
      style: highlightStyle,
    ));
    start = idx + q.length;
  }
  return spans;
}

/// 仅挂载在临期卡片内的倒计时徽标（1s timer 只刷新自身，dispose 取消）。
class _ExpiryCountdownBadge extends StatefulWidget {
  const _ExpiryCountdownBadge({required this.expiresAt});

  final DateTime expiresAt;

  @override
  State<_ExpiryCountdownBadge> createState() => _ExpiryCountdownBadgeState();
}

class _ExpiryCountdownBadgeState extends State<_ExpiryCountdownBadge> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() {});
      if (DateTime.now().isAfter(widget.expiresAt)) {
        _timer?.cancel();
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final Duration remain = widget.expiresAt.difference(DateTime.now());
    final int seconds = remain.inSeconds.clamp(0, 600);
    final int mm = seconds ~/ 60;
    final int ss = seconds % 60;
    final String label =
        '${mm.toString().padLeft(2, '0')}:${ss.toString().padLeft(2, '0')}';
    final Color color = AppColorsV2.dangerColor(context);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        SizedBox(
          width: 10,
          height: 10,
          child: CircularProgressIndicator(
            strokeWidth: 1.5,
            value: seconds / 600.0,
            color: color,
          ),
        ),
        const SizedBox(width: 3),
        Text(
          label,
          style: Theme.of(context).textTheme.labelSmall?.copyWith(
                color: color,
                fontSize: 10,
                fontFeatures: const <ui.FontFeature>[
                  ui.FontFeature.tabularFigures(),
                ],
              ),
        ),
      ],
    );
  }
}

/// 标签直显上限：超出部分折叠为「+N」。
const int _kMaxVisibleTags = 3;

/// 单个标签 chip 的最大宽度。
const double _kTagChipMaxWidth = 140.0;

/// 条目标签 chips。
class ClipboardTagChips extends StatelessWidget {
  const ClipboardTagChips({super.key, required this.tags});

  final List<String> tags;

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final ColorScheme scheme = theme.colorScheme;
    final TextStyle style = theme.textTheme.labelSmall?.copyWith(
          color: scheme.onSecondaryContainer,
          fontSize: 11,
          fontWeight: FontWeight.w500,
        ) ??
        TextStyle(color: scheme.onSecondaryContainer, fontSize: 11);
    final int hiddenCount = tags.length - _kMaxVisibleTags;

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          for (final String tag in tags.take(_kMaxVisibleTags))
            Padding(
              padding: const EdgeInsets.only(right: AppSpacing.xs),
              child: _buildChip(theme, tag, style),
            ),
          if (hiddenCount > 0)
            Padding(
              padding: const EdgeInsets.only(right: AppSpacing.xs),
              child: _buildChip(theme, '+', style),
            ),
        ],
      ),
    );
  }

  Widget _buildChip(ThemeData theme, String label, TextStyle style) {
    final ColorScheme scheme = theme.colorScheme;
    return Container(
      alignment: Alignment.center,
      constraints: const BoxConstraints(maxWidth: _kTagChipMaxWidth),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: scheme.secondaryContainer,
        borderRadius: BorderRadius.circular(AppShapesV2.sm),
      ),
      child: Text(
        label,
        style: style,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
    );
  }
}

/// 过期时间选择结果。
class ExpiryChoice {
  const ExpiryChoice(this.expiresAt);
  final DateTime? expiresAt;
}

/// 过期时间预设选择对话框。
Future<ExpiryChoice?> showExpiryPickerDialog(BuildContext context) {
  final AppLocalizations l10n = AppLocalizations.of(context);
  final DateTime now = DateTime.now();
  return showDialog<ExpiryChoice>(
    context: context,
    builder: (BuildContext dialogContext) => SimpleDialog(
      title: Text(l10n.setExpiry),
      children: <Widget>[
        SimpleDialogOption(
          onPressed: () =>
              Navigator.of(dialogContext).pop(const ExpiryChoice(null)),
          child: Text(l10n.expiryNever),
        ),
        SimpleDialogOption(
          onPressed: () => Navigator.of(dialogContext).pop(
            ExpiryChoice(now.add(const Duration(hours: 1))),
          ),
          child: Text(l10n.expiryOneHour),
        ),
        SimpleDialogOption(
          onPressed: () => Navigator.of(dialogContext).pop(
            ExpiryChoice(now.add(const Duration(hours: 24))),
          ),
          child: Text(l10n.expiryOneDay),
        ),
        SimpleDialogOption(
          onPressed: () => Navigator.of(dialogContext).pop(
            ExpiryChoice(now.add(const Duration(hours: 168))),
          ),
          child: Text(l10n.expiryOneWeek),
        ),
        SimpleDialogOption(
          onPressed: () => Navigator.of(dialogContext).pop(
            ExpiryChoice(now.add(const Duration(hours: 720))),
          ),
          child: Text(l10n.expiryOneMonth),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: <Widget>[
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(),
                child: Text(l10n.cancel),
              ),
            ],
          ),
        ),
      ],
    ),
  );
}

/// 标签编辑对话框。
Future<List<String>?> showTagsEditorDialog(
  BuildContext context, {
  required List<String> initialTags,
}) {
  final AppLocalizations l10n = AppLocalizations.of(context);
  final TextEditingController controller =
      TextEditingController(text: initialTags.join(', '));
  return showDialog<List<String>>(
    context: context,
    builder: (BuildContext dialogContext) => AlertDialog(
      title: Text(l10n.editTags),
      content: TextField(
        controller: controller,
        autofocus: true,
        maxLines: 3,
        minLines: 1,
        decoration: InputDecoration(hintText: l10n.tagsHint),
      ),
      actions: <Widget>[
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(),
          child: Text(l10n.cancel),
        ),
        TextButton(
          onPressed: () =>
              Navigator.of(dialogContext).pop(parseTagInput(controller.text)),
          child: Text(l10n.save),
        ),
      ],
    ),
  );
}

/// 解析标签输入。
List<String> parseTagInput(String raw) {
  final List<String> tags = <String>[];
  for (final String part in raw.split(RegExp(r'[,，\n]'))) {
    final String tag = part.trim();
    if (tag.isEmpty || tags.contains(tag)) {
      continue;
    }
    tags.add(tag);
  }
  return tags;
}
