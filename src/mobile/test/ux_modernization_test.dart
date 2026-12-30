import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';

import 'package:clipsync_mobile/l10n/app_localizations.dart';
import 'package:clipsync_mobile/models/clipboard_item.dart';
import 'package:clipsync_mobile/providers/clipboard_provider.dart';
import 'package:clipsync_mobile/services/cache_service.dart';
import 'package:clipsync_mobile/screens/clipboard/item_detail_screen.dart';
import 'package:clipsync_mobile/utils/color_format.dart';
import 'package:clipsync_mobile/utils/external_link.dart';
import 'package:clipsync_mobile/widgets/clipboard_card.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('color_format', () {
    test('解析 #RGB / #RRGGBB / rgb() / hsl() 并往返一致', () {
      expect(formatColorHex(tryParseCssColor('#0af')!), '#00AAFF');
      expect(formatColorHex(tryParseCssColor('#00AAFF')!), '#00AAFF');
      expect(formatColorRgb(tryParseCssColor('#00AAFF')!), 'rgb(0, 170, 255)');
      expect(
        formatColorHex(tryParseCssColor('rgb(0, 170, 255)')!),
        '#00AAFF',
      );
      final hslColor = tryParseCssColor('hsl(210, 100%, 21%)');
      expect(hslColor, isNotNull);
      expect(tryParseCssColor(formatColorHsl(hslColor!)), isNotNull);
    });

    test('非法输入返回 null 且不误判普通文本', () {
      expect(tryParseCssColor('hello'), isNull);
      expect(tryParseCssColor('#12'), isNull);
      expect(tryParseCssColor('#GGGGGG'), isNull);
      expect(tryParseCssColor('rgb(256, 0, 0)'), isNull);
      expect(tryParseCssColor('hsl(120, 120%, 50%)'), isNull);
      expect(tryParseCssColor('前缀 #00AAFF 后缀'), isNull);
    });
  });

  group('缓存键用户隔离与哈希文件名', () {
    test('buildScopedCacheKey 与 cacheFileNameForKey 隔离用户且文件名安全', () {
      final a = buildScopedCacheKey('clipboard_list_page_1#q=a&b=c', userScope: 'A');
      final b = buildScopedCacheKey('clipboard_list_page_1#q=a&b=c', userScope: 'B');
      final anon = buildScopedCacheKey('clipboard_list_page_1');
      expect(a, isNot(b));
      expect(anon, startsWith('anonymous:'));

      final fa = cacheFileNameForKey('clipboard_list_page_1#q=a&b=c', userScope: 'A');
      final fb = cacheFileNameForKey('clipboard_list_page_1#q=a&b=c', userScope: 'B');
      expect(fa, matches(RegExp(r'^[0-9a-f]{64}\.cache$')));
      expect(fa, isNot(fb));
      expect(fa.contains('a&b'), isFalse);
    });

    test('CacheService 磁盘缓存按用户隔离、removeWhere 与 clearCurrentUser 生效', () async {
      final temp = await Directory.systemTemp.createTemp('clipsync_t2_cache_');
      addTearDown(() async {
        CacheService.debugDocumentsDirectoryProvider = null;
        if (await temp.exists()) await temp.delete(recursive: true);
      });
      CacheService.debugDocumentsDirectoryProvider = () async => temp;

      final cache = CacheService.instance;
      cache.setUserScope('userA');
      await cache.initialize();

      await cache.set<Map<String, dynamic>>(
        'clipboard_list_page_1',
        <String, dynamic>{'items': <dynamic>[], 'owner': 'A'},
        ttl: const Duration(minutes: 2),
      );
      expect(
        (await cache.get<Map<String, dynamic>>('clipboard_list_page_1'))?['owner'],
        'A',
      );
      final cacheDir = Directory('${temp.path}/cache');
      final files = cacheDir.listSync().whereType<File>().toList();
      expect(files.length, 1);
      expect(files.single.path, isNot(contains('clipboard_list')));

      cache.setUserScope('userB');
      // 新用户即使磁盘上已有 A 的文件，也读不到 A 的缓存
      expect(await cache.get<Map<String, dynamic>>('clipboard_list_page_1'), isNull);

      cache.setUserScope('userA');
      await cache.removeWhere((k) => k.startsWith('clipboard_list'));
      expect(await cache.get<Map<String, dynamic>>('clipboard_list_page_1'), isNull);

      // 验证 clearCurrentUser 不影响磁盘上其它 scope 数据
      await cache.set<String>('other', 'A-other');
      cache.setUserScope('userB');
      await cache.set<String>('other', 'B-other');
      await cache.clearCurrentUser();
      expect(await cache.get<String>('other'), isNull);
      cache.setUserScope('userA');
      expect(await cache.get<String>('other'), 'A-other');

      cache.setUserScope(null);
    });
  });

  group('ClipboardCard 富类型渲染', () {
    Widget wrap(Widget child, {String? searchQuery}) {
      return MultiProvider(
        providers: [
          ChangeNotifierProvider<ClipboardProvider>(
            create: (_) => ClipboardProvider(),
          ),
        ],
        child: MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          locale: const Locale('zh'),
          home: Scaffold(
            body: SizedBox(width: 420, child: child),
          ),
        ),
      );
    }

    testWidgets('颜色卡：色票块 + HEX/RGB/HSL 切换', (tester) async {
      final item = ClipboardItem(
        id: 'c1',
        contentType: 'text',
        contentPreview: '#00AAFF',
        createdAt: DateTime(2026, 12, 30),
      );
      await tester.pumpWidget(wrap(ClipboardCard(item: item, enableSwipe: false)));
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey<String>('color-swatch')), findsOneWidget);
      expect(find.text('#00AAFF'), findsWidgets);

      await tester.tap(find.byKey(const ValueKey<String>('color-chip-rgb')));
      await tester.pump();
      expect(find.text('rgb(0, 170, 255)'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey<String>('color-chip-hsl')));
      await tester.pump();
      expect(
        find.text(formatColorHsl(tryParseCssColor('#00AAFF')!)),
        findsOneWidget,
      );
    });

    test('ExternalLinkOpener 仅允许 http/https 合法 URL', () {
      expect(ExternalLinkOpener.isSafeHttpUrl('https://example.com/a?b=1'), isTrue);
      expect(ExternalLinkOpener.isSafeHttpUrl('http://example.com'), isTrue);
      expect(ExternalLinkOpener.isSafeHttpUrl('intent://example.com#Intent;scheme=foo;end'), isFalse);
      expect(ExternalLinkOpener.isSafeHttpUrl('javascript:alert(1)'), isFalse);
      expect(ExternalLinkOpener.isSafeHttpUrl('https://'), isFalse);
    });

    testWidgets('链接卡：域名加粗 + 打开按钮调原生外部链接且不假跳详情', (tester) async {
      final List<MethodCall> calls = <MethodCall>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(ExternalLinkOpener.channel, (MethodCall call) async {
        calls.add(call);
        if (call.method == 'openExternalUrl') return true;
        return null;
      });
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(ExternalLinkOpener.channel, null);
      });

      final item = ClipboardItem(
        id: 'l1',
        contentType: 'link',
        contentPreview: 'https://example.com/docs?q=1',
        createdAt: DateTime(2026, 12, 30),
      );
      await tester.pumpWidget(wrap(ClipboardCard(item: item, enableSwipe: false)));
      await tester.pumpAndSettle();

      expect(find.textContaining('example.com'), findsWidgets);
      final Finder btn = find.byKey(const ValueKey<String>('open-link-button'));
      expect(btn, findsOneWidget);
      await tester.tap(btn);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(calls.any((c) => c.method == 'openExternalUrl'), isTrue);
      expect(find.byType(ItemDetailScreen), findsNothing);
    });

    testWidgets('OCR 命中高亮 + 临期倒计时徽标 + 隐私面纱切换', (tester) async {
      final item = ClipboardItem(
        id: 'img1',
        contentType: 'image',
        contentPreview: '普通预览',
        ocrText: 'Hello SecretCode 123',
        expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        createdAt: DateTime.now(),
      );
      await tester.pumpWidget(wrap(
        ClipboardCard(item: item, enableSwipe: false, searchQuery: 'secretcode'),
      ));
      await tester.pump();

      expect(find.byKey(const ValueKey<String>('ocr-summary')), findsOneWidget);
      expect(find.textContaining('04:'), findsWidgets);
      // 计时器到期/销毁无异常
      ClipboardProvider.privacyVeilListenable.value = true;
      await tester.pump(const Duration(milliseconds: 250));
      ClipboardProvider.privacyVeilListenable.value = false;
      await tester.pump(const Duration(milliseconds: 250));
      await tester.pumpWidget(const SizedBox.shrink());
    });
  });
}
