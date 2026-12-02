import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:feedbackrelay/feedbackrelay.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  // These tests use a real loopback server rather than the binding's HTTP stub.
  HttpOverrides.global = null;
  late HttpServer server;
  late Directory files;
  late File png;
  late List<Map<String, Object?>> events;
  late List<List<int>> forms;
  late List<String> calls;
  late int captures;
  late bool rejectFirst;
  late bool rejectStorage;
  late bool failCapture;
  late bool waitForResponse;
  late Completer<void> entered;
  late Completer<void> resume;
  late Completer<void>? collection;
  Completer<Object?>? captureWait;
  RelayClient client({bool screenshot = true, RelayReplayProvider? replay}) =>
      RelayClient(
        teamId: 'team',
        relayId: 'relay',
        publishableKey: 'pk_test',
        appId: 'example.app',
        screenshot: screenshot,
        baseUrl: 'http://127.0.0.1:${server.port}',
        replay: replay,
      );
  setUp(() async {
    files = await Directory.systemTemp.createTemp('relay-core-test-');
    png = await File(
      '${files.path}/capture.png',
    ).writeAsBytes([137, 80, 78, 71, 13, 10, 26, 10]);
    events = [];
    forms = [];
    calls = [];
    captures = 0;
    rejectFirst = false;
    rejectStorage = false;
    failCapture = false;
    waitForResponse = false;
    entered = Completer<void>();
    resume = Completer<void>();
    collection = null;
    captureWait = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('app.feedbackrelay/sdk'),
          (call) async {
            if (call.method == 'collect') {
              if (collection != null) await collection!.future;
              return {
                'app': {'id': 'example.app'},
                'device': {'language': 'en'},
              };
            }
            if (call.method == 'capture') {
              captures++;
              if (captureWait != null) return captureWait!.future;
              if (failCapture) throw PlatformException(code: 'unavailable');
              return {
                'uri': png.uri.toString(),
                'width': 1,
                'height': 1,
                'byteSize': 8,
              };
            }
            if (call.method == 'inspectFiles') {
              final uris = (call.arguments as Map)['uris'] as List;
              return [
                for (final uri in uris)
                  {
                    'uri': uri,
                    'byteSize': await File.fromUri(
                      Uri.parse(uri as String),
                    ).length(),
                  },
              ];
            }
            return null;
          },
        );
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      try {
        final bytes = await request.fold<List<int>>(
          [],
          (value, part) => value..addAll(part),
        );
        calls.add(request.uri.path);
        if (request.uri.path == '/storage') {
          request.response.statusCode = rejectStorage ? 503 : 204;
          await request.response.close();
          return;
        }
        String json;
        if (request.headers.contentType?.mimeType == 'multipart/form-data') {
          forms.add(bytes);
          json = RegExp(
            'name="_relay_metadata"\r\n\r\n(.*?)\r\n--',
            dotAll: true,
          ).firstMatch(utf8.decode(bytes, allowMalformed: true))!.group(1)!;
        } else {
          json = utf8.decode(bytes);
        }
        final body = Map<String, Object?>.from(jsonDecode(json) as Map);
        if (request.uri.path.endsWith('/uploads')) {
          request.response.headers.contentType = ContentType.json;
          request.response.write(
            jsonEncode({
              'uploadId': 'image-id',
              'url': 'http://127.0.0.1:${server.port}/storage',
              'fields': {'policy': 'ticket'},
              'expiresAt': DateTime.now()
                  .toUtc()
                  .add(const Duration(minutes: 1))
                  .toIso8601String(),
            }),
          );
        } else {
          events.add(body);
          if (!entered.isCompleted) entered.complete();
          if (waitForResponse) await resume.future;
          if (rejectFirst) {
            rejectFirst = false;
            request.response.statusCode = 503;
          } else {
            request.response.headers.contentType = ContentType.json;
            request.response.write(
              jsonEncode({
                'receipt': {
                  'id': 'server-id',
                  'submissionId': body['submissionId'],
                  'receivedAt': DateTime.now().toUtc().toIso8601String(),
                },
              }),
            );
          }
        }
        await request.response.close();
      } catch (_) {
        try {
          await request.response.close();
        } catch (_) {}
      }
    });
  });
  tearDown(() async {
    if (!resume.isCompleted) resume.complete();
    await server.close(force: true);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('app.feedbackrelay/sdk'),
          null,
        );
    await files.delete(recursive: true);
  });

  test(
    'send snapshots data/context before awaiting collection and returns a validated receipt',
    () async {
      collection = Completer<void>();
      final relay = client(screenshot: false);
      final data = <String, Object?>{'message': 'original'};
      final context = <String, Object?>{'userId': 'first'};
      relay.setContext(context);
      String? observed;
      final sending = relay.send(
        data,
        onCollected: (snapshot) {
          observed = snapshot.json;
        },
      );
      data['message'] = 'changed';
      context['userId'] = 'changed';
      relay.clearContext();
      collection!.complete();
      final receipt = await sending;
      expect(events.single['data'], {'message': 'original'});
      expect(events.single['context'], {'userId': 'first'});
      expect((events.single['sdk'] as Map)['version'], '0.1.0');
      expect((events.single['sdk'] as Map)['platform'], 'flutter');
      expect(receipt.submissionId, events.single['submissionId']);
      expect(observed, isNot(contains('pk_test')));
      expect(captures, 0);
      relay.destroy();
    },
  );

  test(
    'PNG uses ticket and binary upload before finalization, with a detached local preview',
    () async {
      final relay = client();
      RelayCollected? local;
      await relay.send(
        'hello',
        onCollected: (value) {
          local = value;
          value.screenshot?[0] = 0;
        },
      );
      expect(calls, [
        '/v1/sdk/teams/team/relays/relay/uploads',
        '/storage',
        '/v1/sdk/teams/team/relays/relay',
      ]);
      expect((events.single['screenshot'] as Map)['byteSize'], 8);
      expect(events.single['uploadId'], 'image-id');
      expect(jsonDecode(local!.json)['submission']['uploadId'], isNull);
      expect(await png.readAsBytes(), [137, 80, 78, 71, 13, 10, 26, 10]);
      relay.destroy();
    },
  );

  test(
    'ordinary delivery failure is catchable and explicit retry retains the ID and capture ceiling',
    () async {
      rejectFirst = true;
      final relay = client();
      RelaySendException? failure;
      try {
        await relay.send({'message': 'retry'}, screenshot: false);
      } on RelaySendException catch (error) {
        failure = error;
      }
      expect(failure?.code, 'delivery');
      final receipt = await relay.send(
        {'message': 'retry'},
        submissionId: failure!.submissionId,
        screenshot: true,
      );
      expect(receipt.submissionId, failure.submissionId);
      expect(captures, 0);
      expect(events.every((event) => !event.containsKey('screenshot')), true);
      relay.destroy();
    },
  );

  test(
    'caller multipart fields and binary files stay ordered and are not embedded in JSON',
    () async {
      final relay = client(screenshot: false);
      final file = await File(
        '${files.path}/notes.bin',
      ).writeAsBytes([0, 255, 1]);
      final data = RelayFormData()
        ..append('tag', 'one')
        ..append('tag', 'two')
        ..appendFile('attachment', RelayFile.uri(file.uri, filename: '雪.bin'));
      RelayCollected? local;
      await relay.send(
        data,
        onCollected: (value) {
          local = value;
        },
      );
      final wire = utf8.decode(forms.single, allowMalformed: true);
      expect(wire.indexOf('one'), lessThan(wire.indexOf('two')));
      expect(wire, contains('filename="雪.bin"'));
      final offset = forms.single.indexOf(255);
      expect(forms.single.sublist(offset - 1, offset + 2), [0, 255, 1]);
      expect(events.single.containsKey('data'), false);
      final preview = jsonDecode(local!.json) as Map;
      expect((preview['formData'] as List).map((entry) => entry['name']), [
        'tag',
        'tag',
        'attachment',
      ]);
      expect(local!.json, isNot(contains(file.path)));
      expect(await file.exists(), true);
      relay.destroy();
    },
  );

  test(
    'failed capture permits data but failed selected-image upload needs an explicit retry',
    () async {
      final relay = client();
      failCapture = true;
      await relay.send('capture unavailable');
      expect(events.single['screenshot'], isNull);
      failCapture = false;
      rejectStorage = true;
      RelaySendException? failure;
      try {
        await relay.send('upload failed');
      } on RelaySendException catch (error) {
        failure = error;
      }
      expect(failure?.code, 'delivery');
      expect(events, hasLength(1));
      final receipt = await relay.send(
        'upload failed',
        submissionId: failure!.submissionId,
        screenshot: false,
      );
      expect(receipt.submissionId, failure.submissionId);
      expect(events.last['screenshot'], isNull);
      expect(captures, 2);
      relay.destroy();
    },
  );

  test(
    'observer exceptions are contained and observer cancellation prevents delivery',
    () async {
      final relay = client(screenshot: false);
      await relay.send(
        'works',
        onCollected: (_) {
          throw StateError('observer failed');
        },
      );
      final token = RelayCancellationToken();
      await expectLater(
        relay.send(
          'cancelled',
          cancellation: token,
          onCollected: (_) {
            token.cancel();
          },
        ),
        throwsA(
          isA<RelaySendException>().having((e) => e.code, 'code', 'cancelled'),
        ),
      );
      expect(events, hasLength(1));
      relay.destroy();
    },
  );

  test(
    'four active sends are bounded and destroy cancels only this client',
    () async {
      waitForResponse = true;
      final relay = client(screenshot: false);
      final sends = [
        for (var i = 0; i < 4; i++) relay.send({'index': i}),
      ];
      final checks = [
        for (final send in sends)
          expectLater(
            send,
            throwsA(
              isA<RelaySendException>().having(
                (e) => e.code,
                'code',
                'cancelled',
              ),
            ),
          ),
      ];
      await expectLater(
        relay.send('fifth'),
        throwsA(
          isA<RelaySendException>().having((e) => e.code, 'code', 'busy'),
        ),
      );
      await entered.future;
      relay.destroy();
      await Future.wait(checks);
      await expectLater(
        relay.send('after destroy'),
        throwsA(
          isA<RelaySendException>().having((e) => e.code, 'code', 'destroyed'),
        ),
      );
    },
  );

  test(
    'ordinary event failure keeps original replay history while cancellation releases it',
    () async {
      rejectFirst = true;
      final recorder = _Recorder();
      final relay = client(replay: recorder);
      RelaySendException? error;
      try {
        await relay.send({'message': 'retry media'});
      } on RelaySendException catch (value) {
        error = value;
      }
      final lease = recorder.attachment.leases[error!.submissionId]!;
      expect(lease.cancelled, false);
      await relay.send({
        'message': 'retry media',
      }, submissionId: error.submissionId);
      await Future<void>.delayed(Duration.zero);
      expect(lease.acceptances, 1);
      expect(captures, 0);
      final token = RelayCancellationToken();
      await expectLater(
        relay.send(
          'cancel',
          cancellation: token,
          onCollected: (_) {
            token.cancel();
          },
        ),
        throwsA(isA<RelaySendException>()),
      );
      await Future<void>.delayed(Duration.zero);
      expect(recorder.attachment.leases.values.last.cancelled, true);
      relay.destroy();
    },
  );

  test(
    'destroy does not cancel a caller token shared with another client',
    () async {
      waitForResponse = true;
      final token = RelayCancellationToken();
      final first = client(screenshot: false);
      final second = client(screenshot: false);
      final firstSend = first.send('first', cancellation: token);
      final secondSend = second.send('second', cancellation: token);
      final cancelled = expectLater(
        firstSend,
        throwsA(
          isA<RelaySendException>().having((e) => e.code, 'code', 'cancelled'),
        ),
      );
      await Future.doWhile(() async {
        await Future<void>.delayed(const Duration(milliseconds: 1));
        return events.length < 2;
      }).timeout(const Duration(seconds: 5));
      first.destroy();
      expect(token.isCancelled, false);
      await cancelled;
      resume.complete();
      final receipt = await secondSend;
      expect(
        receipt.submissionId,
        events.singleWhere(
          (event) => event['data'] == 'second',
        )['submissionId'],
      );
      second.destroy();
      expect(token.isCancelled, false);
    },
  );

  test(
    'invalid inputs release replay slots before the next valid send',
    () async {
      final recorder = _Recorder.limited();
      final relay = client(replay: recorder);
      await Future<void>.delayed(Duration.zero);
      final oversized = 'x' * 65536;
      for (var i = 0; i < 4; i++) {
        await expectLater(
          relay.send(oversized),
          throwsA(
            isA<RelaySendException>().having(
              (e) => e.code,
              'code',
              'invalid-data',
            ),
          ),
        );
      }
      await Future<void>.delayed(Duration.zero);
      expect(recorder.attachment.leases, hasLength(4));
      expect(
        recorder.attachment.leases.values.every((lease) => lease.cancelled),
        true,
      );
      expect(events, isEmpty);
      await relay.send({'message': 'valid'});
      await Future<void>.delayed(Duration.zero);
      expect(recorder.attachment.leases.values.last.acceptances, 1);
      relay.destroy();
    },
  );

  test('explicit caller cancellation still cancels both clients', () async {
    waitForResponse = true;
    final token = RelayCancellationToken();
    final first = client(screenshot: false);
    final second = client(screenshot: false);
    final checks = [
      for (final relay in [first, second])
        expectLater(
          relay.send('cancel together', cancellation: token),
          throwsA(
            isA<RelaySendException>().having(
              (e) => e.code,
              'code',
              'cancelled',
            ),
          ),
        ),
    ];
    await Future.doWhile(() async {
      await Future<void>.delayed(const Duration(milliseconds: 1));
      return events.length < 2;
    }).timeout(const Duration(seconds: 5));
    token.cancel();
    await Future.wait(checks);
    expect(token.isCancelled, true);
    await expectLater(
      second.send('already cancelled', cancellation: token),
      throwsA(
        isA<RelaySendException>().having((e) => e.code, 'code', 'cancelled'),
      ),
    );
    expect(events, hasLength(2));
    first.destroy();
    second.destroy();
  });

  test(
    'a capture timeout releases queued work and ignores its late result',
    () async {
      final relay = client();
      final lateCapture = Completer<Object?>();
      captureWait = lateCapture;
      await relay.send('capture timed out');
      expect(events.single['screenshot'], isNull);
      captureWait = null;
      await relay.send('later capture');
      expect(events.last['screenshot'], isNotNull);
      expect(captures, 2);
      lateCapture.complete({
        'uri': png.uri.toString(),
        'width': 1,
        'height': 1,
        'byteSize': 8,
      });
      await Future<void>.delayed(Duration.zero);
      expect(events.first['screenshot'], isNull);
      relay.destroy();
    },
  );

  test('a ready recorder freezes before user error formatting', () async {
    final order = <String>[];
    final relay = client(replay: _Recorder(order));
    await Future<void>.delayed(Duration.zero);
    await relay.send(_OrderError(order));
    expect(order.take(2), ['freeze', 'format']);
    relay.destroy();
  });

  test(
    'invalid options/data and local file limits fail without contacting the server',
    () async {
      final relay = client(screenshot: false);
      await expectLater(
        relay.send('value', submissionId: 'not-a-uuid'),
        throwsA(
          isA<RelaySendException>().having(
            (e) => e.code,
            'code',
            'invalid-options',
          ),
        ),
      );
      await expectLater(
        relay.send(List.filled(65536, 'x').join()),
        throwsA(
          isA<RelaySendException>().having(
            (e) => e.code,
            'code',
            'invalid-data',
          ),
        ),
      );
      final form = RelayFormData()..append('_relay_key', 'reserved');
      await expectLater(
        relay.send(form),
        throwsA(
          isA<RelaySendException>().having(
            (e) => e.code,
            'code',
            'invalid-data',
          ),
        ),
      );
      expect(calls, isEmpty);
      relay.destroy();
    },
  );
}

class _Recorder implements RelayReplayProvider {
  _Recorder([List<String>? order]) : attachment = _Attachment(order);
  _Recorder.limited() : attachment = _Attachment(null, maxLeases: 4);
  final _Attachment attachment;
  @override
  Future<RelayReplayAttachment> attach(RelayReplayScope scope) async =>
      attachment;
}

class _Attachment implements RelayReplayAttachment {
  _Attachment(this.order, {this.maxLeases});
  final List<String>? order;
  final int? maxLeases;
  final leases = <String, _Lease>{};
  @override
  Future<RelayReplayLease> freeze(
    String submissionId, {
    required DateTime invokedAt,
    required bool isRetry,
    required bool allowed,
  }) async {
    order?.add('freeze');
    if (!leases.containsKey(submissionId) &&
        maxLeases != null &&
        leases.values.where((lease) => !lease.cancelled).length >= maxLeases!) {
      throw StateError('Replay slots are full.');
    }
    return leases.putIfAbsent(submissionId, _Lease.new);
  }

  @override
  Future<void> detach() async {
    for (final lease in leases.values) {
      await lease.cancel();
    }
  }
}

class _OrderError implements Exception {
  _OrderError(this.order);
  final List<String> order;
  @override
  String toString() {
    order.add('format');
    return 'sample';
  }
}

class _Lease implements RelayReplayLease {
  bool cancelled = false;
  int acceptances = 0;
  @override
  Future<void> accepted(RelayReceipt receipt) async {
    acceptances++;
  }

  @override
  Future<void> cancel() async {
    cancelled = true;
  }
}
