import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clipsync_mobile/services/app_exception.dart';
import 'package:clipsync_mobile/services/update_service.dart';

Map<String, dynamic> _validUpdateJson() => <String, dynamic>{
      'versionName': '0.2.0',
      'versionCode': 2,
      'notes': '修复若干问题\n新增自动更新',
      'pubDate': '2026-12-30T10:00:00.000Z',
      'forceUpdate': false,
      'apk': <String, dynamic>{
        'url': 'https://example.com/clipsync-0.2.0.apk',
        'size': 12345678,
        'sha256': 'a' * 64,
        'signingCertSha256': 'b' * 64,
      },
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('AndroidUpdateInfo 解析', () {
    test('解析完整 200 响应', () {
      final info = AndroidUpdateInfo.fromJson(_validUpdateJson());
      expect(info.versionName, '0.2.0');
      expect(info.versionCode, 2);
      expect(info.notes, contains('自动更新'));
      expect(info.pubDate, DateTime.parse('2026-12-30T10:00:00.000Z'));
      expect(info.forceUpdate, isFalse);
      expect(info.apk.url, 'https://example.com/clipsync-0.2.0.apk');
      expect(info.apk.size, 12345678);
      expect(info.apk.sha256, 'a' * 64);
      expect(info.apk.signingCertSha256, 'b' * 64);
      expect(info.isNewerThan(1), isTrue);
      expect(info.isNewerThan(2), isFalse);
    });

    test('forceUpdate 缺省为 false，notes 缺省为空串', () {
      final json = _validUpdateJson()
        ..remove('forceUpdate')
        ..remove('notes')
        ..remove('pubDate');
      final info = AndroidUpdateInfo.fromJson(json);
      expect(info.forceUpdate, isFalse);
      expect(info.notes, '');
      expect(info.pubDate, isNull);
    });

    test('缺 versionName 抛 FormatException', () {
      final json = _validUpdateJson()..remove('versionName');
      expect(() => AndroidUpdateInfo.fromJson(json), throwsFormatException);
    });

    test('versionCode 非正整数抛 FormatException', () {
      final json = _validUpdateJson()..['versionCode'] = 0;
      expect(() => AndroidUpdateInfo.fromJson(json), throwsFormatException);
      final json2 = _validUpdateJson()..['versionCode'] = 'abc';
      expect(() => AndroidUpdateInfo.fromJson(json2), throwsFormatException);
    });

    test('缺 apk 抛 FormatException', () {
      final json = _validUpdateJson()..remove('apk');
      expect(() => AndroidUpdateInfo.fromJson(json), throwsFormatException);
    });

    test('apk 缺 url / size 非法抛 FormatException', () {
      final noUrl = _validUpdateJson();
      (noUrl['apk'] as Map<String, dynamic>).remove('url');
      expect(() => AndroidUpdateInfo.fromJson(noUrl), throwsFormatException);

      final badSize = _validUpdateJson();
      (badSize['apk'] as Map<String, dynamic>)['size'] = -1;
      expect(() => AndroidUpdateInfo.fromJson(badSize), throwsFormatException);
    });
  });

  group('AppUpdateInfo.fromMap', () {
    test('解析 supportedAbis 并取主 ABI', () {
      final info = AppUpdateInfo.fromMap(<String, dynamic>{
        'versionName': '0.1.0',
        'versionCode': 1,
        'packageName': 'com.clipsync.clipsync_mobile',
        'signingCertSha256': 'c' * 64,
        'supportedAbis': <String>['arm64-v8a', 'armeabi-v7a'],
      });
      expect(info.versionName, '0.1.0');
      expect(info.versionCode, 1);
      expect(info.primaryAbi, 'arm64-v8a');
      expect(info.supportedAbis, hasLength(2));
    });

    test('缺失字段容错', () {
      final info = AppUpdateInfo.fromMap(<String, dynamic>{});
      expect(info.versionName, '');
      expect(info.versionCode, 0);
      expect(info.primaryAbi, isNull);
    });
  });

  group('版本比较与节流纯逻辑', () {
    test('isNewerVersion 仅在远端 versionCode 更大时为真', () {
      expect(
        UpdateService.isNewerVersion(remoteVersionCode: 3, currentVersionCode: 2),
        isTrue,
      );
      expect(
        UpdateService.isNewerVersion(remoteVersionCode: 2, currentVersionCode: 2),
        isFalse,
      );
      expect(
        UpdateService.isNewerVersion(remoteVersionCode: 1, currentVersionCode: 2),
        isFalse,
      );
    });

    test('isCheckDue：首次到期 / 24h 内未到期 / 满 24h 到期', () {
      final now = DateTime(2026, 12, 30, 12);
      expect(
        UpdateService.isCheckDue(lastCheckedAt: null, now: now),
        isTrue,
      );
      expect(
        UpdateService.isCheckDue(
          lastCheckedAt: now.subtract(const Duration(hours: 23)),
          now: now,
        ),
        isFalse,
      );
      expect(
        UpdateService.isCheckDue(
          lastCheckedAt: now.subtract(const Duration(hours: 24)),
          now: now,
        ),
        isTrue,
      );
      expect(
        UpdateService.isCheckDue(
          lastCheckedAt: now.subtract(const Duration(hours: 25)),
          now: now,
        ),
        isTrue,
      );
    });

    test('shouldAutoCheckNow 受开关控制', () {
      final now = DateTime(2026, 12, 30, 12);
      expect(
        UpdateService.shouldAutoCheckNow(
          enabled: false,
          lastCheckedAt: null,
          now: now,
        ),
        isFalse,
      );
      expect(
        UpdateService.shouldAutoCheckNow(
          enabled: true,
          lastCheckedAt: null,
          now: now,
        ),
        isTrue,
      );
    });
  });

  group('SharedPreferences 节流与开关', () {
    setUp(() {
      SharedPreferences.setMockInitialValues(<String, Object>{});
    });

    test('默认开启自动检查，首次到期', () async {
      final service = UpdateService();
      expect(await service.isAutoCheckEnabled(), isTrue);
      expect(await service.shouldAutoCheck(), isTrue);
      expect(await service.lastCheckAt(), isNull);
    });

    test('markChecked 后 24h 内不再自动检查', () async {
      final service = UpdateService();
      final t0 = DateTime(2026, 12, 30, 12);
      await service.markChecked(at: t0);

      expect(await service.lastCheckAt(), t0);
      expect(
        await service.shouldAutoCheck(
          now: t0.add(const Duration(hours: 23)),
        ),
        isFalse,
      );
      expect(
        await service.shouldAutoCheck(
          now: t0.add(const Duration(hours: 24)),
        ),
        isTrue,
      );
    });

    test('关闭 auto_check_update 后不再自动检查', () async {
      final service = UpdateService();
      await service.setAutoCheckEnabled(false);
      expect(await service.isAutoCheckEnabled(), isFalse);
      expect(await service.shouldAutoCheck(), isFalse);
    });
  });

  group('checkForUpdate 网络逻辑', () {
    test('200 返回解析后的更新信息，并携带 versionCode/abi/cid', () async {
      late Uri captured;
      final client = MockClient((request) async {
        captured = request.url;
        return http.Response(
          jsonEncode(_validUpdateJson()),
          200,
          headers: <String, String>{
            'content-type': 'application/json; charset=utf-8',
          },
        );
      });
      final service = UpdateService(
        client: client,
        baseUrl: 'https://api.example.com',
      );
      final info = await service.checkForUpdate(
        versionCode: 1,
        abi: 'arm64-v8a',
        cid: 'device-abc',
      );
      expect(info, isNotNull);
      expect(info!.versionCode, 2);
      expect(captured.path, '/api/app/updates/android');
      expect(captured.queryParameters['versionCode'], '1');
      expect(captured.queryParameters['abi'], 'arm64-v8a');
      expect(captured.queryParameters['cid'], 'device-abc');
    });

    test('204 返回 null', () async {
      final client = MockClient((request) async => http.Response('', 204));
      final service = UpdateService(
        client: client,
        baseUrl: 'https://api.example.com',
      );
      final info = await service.checkForUpdate(
        versionCode: 2,
        abi: 'arm64-v8a',
        cid: 'device-abc',
      );
      expect(info, isNull);
    });

    test('非 200/204 抛 checkUpdateFailed', () async {
      final client = MockClient((request) async => http.Response('oops', 500));
      final service = UpdateService(
        client: client,
        baseUrl: 'https://api.example.com',
      );
      await expectLater(
        service.checkForUpdate(versionCode: 1, abi: 'arm64-v8a', cid: 'x'),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.checkUpdateFailed)
              .having((e) => e.detail, 'detail', contains('500')),
        ),
      );
    });

    test('响应体不是合法 JSON 时抛 checkUpdateFailed', () async {
      final client = MockClient((request) async => http.Response('not json', 200));
      final service = UpdateService(
        client: client,
        baseUrl: 'https://api.example.com',
      );
      await expectLater(
        service.checkForUpdate(versionCode: 1, abi: 'arm64-v8a', cid: 'x'),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.checkUpdateFailed),
        ),
      );
    });

    test('网络异常转 networkError', () async {
      final client = MockClient((request) async {
        throw http.ClientException('connection refused');
      });
      final service = UpdateService(
        client: client,
        baseUrl: 'https://api.example.com',
      );
      await expectLater(
        service.checkForUpdate(versionCode: 1, abi: 'arm64-v8a', cid: 'x'),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.networkError),
        ),
      );
    });
  });
}
