import 'package:flutter/services.dart';

/// 外部链接安全打开：仅允许 http/https，走现有 `clipsync/sync` 原生桥调 ACTION_VIEW，
/// 不新增插件依赖；原生返回失败/平台不支持时由调用方回退打开详情页。
class ExternalLinkOpener {
  static const MethodChannel channel = MethodChannel('clipsync/sync');

  static bool isSafeHttpUrl(String raw) {
    final String value = raw.trim();
    if (value.isEmpty || value.contains(RegExp(r'\s'))) return false;
    final Uri? uri = Uri.tryParse(value);
    if (uri == null || !uri.hasAuthority || uri.host.isEmpty) return false;
    final String scheme = uri.scheme.toLowerCase();
    return scheme == 'http' || scheme == 'https';
  }

  static Future<bool> open(String raw) async {
    final String url = raw.trim();
    if (!isSafeHttpUrl(url)) return false;
    try {
      final bool? opened = await channel.invokeMethod<bool>(
        'openExternalUrl',
        <String, dynamic>{'url': url},
      );
      return opened ?? false;
    } on PlatformException {
      return false;
    } on MissingPluginException {
      return false;
    }
  }
}
