import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:feedbackrelay/replay_support.dart';
import 'package:feedbackrelay/src/http_io.dart' show relayReadFile;
import 'package:feedbackrelay/src/transport.dart' show relayReceipt;

void main() {
  late HttpServer server;
  late RelayTransport transport;
  late Future<void> Function(HttpRequest) respond;
  late List<({String path, String? key, String? type, List<int> bytes})>
  requests;
  setUp(() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    requests = [];
    respond = (request) async {
      request.response.headers.contentType = ContentType.json;
      request.response.write('{}');
      await request.response.close();
    };
    server.listen((request) async {
      try {
        final bytes = await request.fold<List<int>>(
          [],
          (all, chunk) => all..addAll(chunk),
        );
        requests.add((
          path: request.uri.path,
          key: request.headers.value('X-Relay-Key'),
          type: request.headers.contentType?.toString(),
          bytes: bytes,
        ));
        await respond(request);
      } catch (_) {
        try {
          await request.response.close();
        } catch (_) {}
      }
    });
    transport = RelayTransport(
      RelayReplayScope(
        baseUrl: 'http://127.0.0.1:${server.port}/prefix',
        teamId: 'team/雪',
        relayId: 'relay',
        publishableKey: 'pk_test',
        appId: 'example.app',
        enabled: true,
      ),
    );
  });
  tearDown(() async {
    transport.close();
    await server.close(force: true);
  });

  test(
    'JSON carries the public key and preserves base paths and encoded scope segments',
    () async {
      await transport.post('', {
        'message': '雪',
      }, cancellation: RelayCancellationToken());
      expect(Uri.parse(requests.single.path).pathSegments, [
        'prefix',
        'v1',
        'sdk',
        'teams',
        'team/雪',
        'relays',
        'relay',
      ]);
      expect(requests.single.key, 'pk_test');
      expect(requests.single.type, startsWith('application/json'));
      expect(jsonDecode(utf8.decode(requests.single.bytes)), {'message': '雪'});
    },
  );

  test(
    'binary storage POST omits the relay key and leaves transport usable for finalization',
    () async {
      final binary = Uint8List.fromList([0, 255, 13, 10, 1]);
      await transport.uploadMultipart(
        url: 'http://127.0.0.1:${server.port}/storage',
        fields: {'policy': 'ticket'},
        file: RelayFile.bytes(binary, filename: '雪.bin'),
        byteSize: binary.length,
        cancellation: RelayCancellationToken(),
      );
      await transport.post('', {
        'complete': true,
      }, cancellation: RelayCancellationToken());
      expect(requests.first.key, isNull);
      expect(requests.first.type, startsWith('multipart/form-data; boundary='));
      final wire = requests.first.bytes;
      expect(
        utf8.decode(wire, allowMalformed: true),
        contains('name="policy"'),
      );
      expect(_contains(wire, binary), true);
      expect(requests.last.key, 'pk_test');
    },
  );

  test(
    'localhost file URIs support previews and binary uploads without remote file access',
    () async {
      final directory = await Directory.systemTemp.createTemp(
        'relay-local-file-',
      );
      try {
        final bytes = Uint8List.fromList([0, 255, 13, 10, 42]);
        final file = File('${directory.path}/local 雪.bin');
        await file.writeAsBytes(bytes);
        final local = file.uri.replace(host: 'localhost');
        expect(await relayReadFile(local, bytes.length, bytes.length), bytes);
        await transport.uploadMultipart(
          url: 'http://127.0.0.1:${server.port}/storage',
          fields: {'policy': 'ticket'},
          file: RelayFile.uri(local, filename: 'source.bin'),
          byteSize: bytes.length,
          cancellation: RelayCancellationToken(),
        );
        expect(requests.single.key, isNull);
        expect(_contains(requests.single.bytes, bytes), true);
        for (final invalid in [
          local.replace(host: 'remote.example'),
          local.replace(port: 123),
        ]) {
          await expectLater(
            relayReadFile(invalid, bytes.length, bytes.length),
            throwsFormatException,
          );
        }
      } finally {
        await directory.delete(recursive: true);
      }
    },
  );

  test('redirects and oversized streamed responses are rejected', () async {
    respond = (request) async {
      request.response.statusCode = 303;
      request.response.headers.set('Location', '/should-not-follow');
      await request.response.close();
    };
    await expectLater(
      transport.post('', {}, cancellation: RelayCancellationToken()),
      throwsA(anything),
    );
    expect(requests, hasLength(1));
    transport.close();
    transport = RelayTransport(
      RelayReplayScope(
        baseUrl: 'http://127.0.0.1:${server.port}',
        teamId: 'team',
        relayId: 'relay',
        publishableKey: 'pk_test',
        appId: 'app',
        enabled: true,
      ),
    );
    respond = (request) async {
      request.response.headers.contentType = ContentType.json;
      request.response.add(Uint8List(65537));
      await request.response.close();
    };
    await expectLater(
      transport.post('', {}, cancellation: RelayCancellationToken()),
      throwsA(anything),
    );
  });

  test(
    'cancellation interrupts a pending response without an SDK retry',
    () async {
      final received = Completer<void>();
      respond = (request) async {
        received.complete();
      };
      final cancellation = RelayCancellationToken();
      final pending = transport.post('', {}, cancellation: cancellation);
      final failure = expectLater(pending, throwsA(anything));
      await received.future;
      cancellation.cancel();
      await failure;
      expect(requests, hasLength(1));
    },
  );

  test(
    'receipt validation rejects missing fields, mismatched IDs and invalid timestamps',
    () {
      expect(relayReceipt({}, 'expected'), isNull);
      for (final receipt in [
        {
          'id': '',
          'submissionId': 'expected',
          'receivedAt': '2026-12-02T00:00:00Z',
        },
        {
          'id': 'server',
          'submissionId': 'different',
          'receivedAt': '2026-12-02T00:00:00Z',
        },
        {'id': 'server', 'submissionId': 'expected', 'receivedAt': 'invalid'},
      ]) {
        expect(
          () => relayReceipt({'receipt': receipt}, 'expected'),
          throwsFormatException,
        );
      }
    },
  );
}

bool _contains(List<int> haystack, List<int> needle) {
  for (var i = 0; i <= haystack.length - needle.length; i++) {
    var matches = true;
    for (var j = 0; j < needle.length; j++) {
      if (haystack[i + j] != needle[j]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}
