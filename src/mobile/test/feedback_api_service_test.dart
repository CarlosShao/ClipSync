import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:clipsync_mobile/services/app_exception.dart';
import 'package:clipsync_mobile/services/feedback_api_service.dart';
import 'package:clipsync_mobile/services/server_config.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    ServerConfig.setBaseUrl('http://test.local');
  });

  group('buildPayload', () {
    test('必填字段 trim，空的可选字段不发送', () {
      final payload = FeedbackApiService.buildPayload(
        title: '  标题  ',
        category: 'bug',
        content: '  详细描述  ',
        contact: '   ',
        appVersion: '',
        platform: 'android',
      );
      expect(payload['title'], '标题');
      expect(payload['category'], 'bug');
      expect(payload['content'], '详细描述');
      expect(payload['platform'], 'android');
      expect(payload.containsKey('contact'), isFalse);
      expect(payload.containsKey('appVersion'), isFalse);
      expect(payload.containsKey('attachments'), isFalse);
    });

    test('携带联系方式和附件', () {
      const attachment = FeedbackAttachment(
        name: 'a.png',
        mimeType: 'image/png',
        size: 3,
        dataUrl: 'data:image/png;base64,AQID',
      );
      final payload = FeedbackApiService.buildPayload(
        title: 't',
        category: 'feature',
        content: 'c',
        contact: ' me@example.com ',
        appVersion: '0.1.0',
        attachments: const <FeedbackAttachment>[attachment],
      );
      expect(payload['contact'], 'me@example.com');
      expect(payload['appVersion'], '0.1.0');
      final list = payload['attachments'] as List<dynamic>;
      expect(list, hasLength(1));
      final item = list.first as Map<String, dynamic>;
      expect(item['name'], 'a.png');
      expect(item['mimeType'], 'image/png');
      expect(item['size'], 3);
      expect(item['dataUrl'], 'data:image/png;base64,AQID');
    });
  });

  group('submitFeedback', () {
    test('发送 Bearer 请求并解析成功响应（含 GitHub Issue 链接）', () async {
      late http.Request captured;
      final client = MockClient((request) async {
        captured = request;
        return http.Response(
          jsonEncode(<String, dynamic>{
            'ok': true,
            'id': 42,
            'githubSynced': true,
            'githubIssueNumber': 7,
            'githubIssueUrl': 'https://github.com/CarlosShao/ClipSync/issues/7',
          }),
          200,
          headers: <String, String>{'content-type': 'application/json'},
        );
      });

      final service = FeedbackApiService();
      final result = await service.submitFeedback(
        title: '标题',
        category: 'bug',
        content: '内容',
        contact: 'me@example.com',
        appVersion: '0.1.0',
        platform: 'android',
        token: 'token-123',
        client: client,
      );

      expect(captured.method, 'POST');
      expect(captured.url.toString(), 'http://test.local/api/feedback');
      expect(captured.headers['Authorization'], 'Bearer token-123');
      expect(captured.headers['Content-Type'], contains('application/json'));
      final body = jsonDecode(captured.body) as Map<String, dynamic>;
      expect(body['title'], '标题');
      expect(body['category'], 'bug');
      expect(body['content'], '内容');
      expect(body['contact'], 'me@example.com');
      expect(body['appVersion'], '0.1.0');
      expect(body['platform'], 'android');

      expect(result.ok, isTrue);
      expect(result.id, 42);
      expect(result.githubSynced, isTrue);
      expect(result.githubIssueNumber, 7);
      expect(
        result.githubIssueUrl,
        'https://github.com/CarlosShao/ClipSync/issues/7',
      );
    });

    test('未同步 GitHub 时 githubIssueUrl 为 null', () async {
      final client = MockClient((request) async {
        return http.Response(
          jsonEncode(<String, dynamic>{
            'ok': true,
            'id': 1,
            'githubSynced': false,
            'githubIssueUrl': null,
          }),
          200,
        );
      });
      final service = FeedbackApiService();
      final result = await service.submitFeedback(
        title: 't',
        category: 'other',
        content: 'c',
        token: 'tok',
        client: client,
      );
      expect(result.ok, isTrue);
      expect(result.id, 1);
      expect(result.githubSynced, isFalse);
      expect(result.githubIssueUrl, isNull);
    });

    test('无 token 抛 noToken', () async {
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'other',
          content: 'c',
          token: '',
        ),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.noToken),
        ),
      );
    });

    test('400 附件超限错误码转中文 detail', () async {
      final client = MockClient((request) async {
        return http.Response(
          jsonEncode(<String, dynamic>{
            'error': 'Attachment too large',
            'code': 'FEEDBACK_ATTACHMENT_TOO_LARGE',
          }),
          400,
        );
      });
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'bug',
          content: 'c',
          token: 'tok',
          client: client,
        ),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.submitFeedbackFailed)
              .having((e) => e.detail, 'detail', contains('8MB')),
        ),
      );
    });

    test('400 标题必填错误码转中文 detail', () async {
      final client = MockClient((request) async {
        return http.Response(
          jsonEncode(<String, dynamic>{
            'error': 'Title is required',
            'code': 'FEEDBACK_TITLE_REQUIRED',
          }),
          400,
        );
      });
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'bug',
          content: 'c',
          token: 'tok',
          client: client,
        ),
        throwsA(
          isA<AppException>().having(
            (e) => e.detail,
            'detail',
            '标题不能为空',
          ),
        ),
      );
    });

    test('401 转 noToken', () async {
      final client = MockClient((request) async => http.Response('', 401));
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'bug',
          content: 'c',
          token: 'expired',
          client: client,
        ),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.noToken),
        ),
      );
    });

    test('500 非 JSON 响应保留 HTTP 状态码', () async {
      final client = MockClient((request) async => http.Response('boom', 500));
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'bug',
          content: 'c',
          token: 'tok',
          client: client,
        ),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.submitFeedbackFailed)
              .having((e) => e.detail, 'detail', contains('500')),
        ),
      );
    });

    test('200 但响应体非 JSON 抛 submitFeedbackFailed', () async {
      final client = MockClient((request) async => http.Response('not json', 200));
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'bug',
          content: 'c',
          token: 'tok',
          client: client,
        ),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.submitFeedbackFailed),
        ),
      );
    });

    test('网络异常转 networkError', () async {
      final client = MockClient((request) async {
        throw http.ClientException('connection refused');
      });
      final service = FeedbackApiService();
      await expectLater(
        service.submitFeedback(
          title: 't',
          category: 'bug',
          content: 'c',
          token: 'tok',
          client: client,
        ),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', AppErrorCodes.networkError),
        ),
      );
    });
  });
}
