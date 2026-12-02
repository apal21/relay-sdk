@TestOn('browser')
library;

import 'dart:js_interop';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:feedbackrelay/src/http_web.dart';
import 'package:feedbackrelay/src/platform_web.dart';

@JS('navigator')
external JSObject get _navigator;
@JS('Object.getOwnPropertyDescriptor')
external JSObject? _descriptor(JSObject object, JSString key);
@JS('Object.defineProperty')
external JSObject _define(JSObject object, JSString key, JSObject descriptor);
@JS('Reflect.deleteProperty')
external bool _delete(JSObject object, JSString key);

@JS('globalThis.fetch')
external JSFunction get _fetch;
@JS('globalThis.fetch')
external set _fetch(JSFunction value);

extension type _Options._(JSObject _) implements JSObject {
  external _FormData get body;
}

extension type _FormData._(JSObject _) implements JSObject {
  external JSArray<JSAny> getAll(JSString name);
  @JS('get')
  external _File? file(JSString name);
}

extension type _File._(JSObject _) implements JSObject {
  external JSString get name;
  external JSString get type;
  external int get size;
  external JSPromise<JSArrayBuffer> arrayBuffer();
}

@JS('Response')
extension type _Response._(JSObject _) implements JSObject {
  external factory _Response(JSString body, JSObject options);
}

void main() {
  test(
    'optional connection hints cannot prevent other browser diagnostics',
    () async {
      final key = 'connection'.toJS;
      final original = _descriptor(_navigator, key);
      final driver = createRelayPlatformDriver();
      try {
        _define(
          _navigator,
          key,
          {
                'configurable': true,
                'value': {
                  'effectiveType': '4g',
                  'rtt': 125,
                  'downlink': 12.5,
                  'saveData': true,
                },
              }.jsify()
              as JSObject,
        );
        var snapshot = await driver.collect('hints');
        expect(snapshot['device'], containsPair('networkEffectiveType', '4g'));
        expect(snapshot['device'], containsPair('networkRttMs', 125));
        expect(snapshot['device'], containsPair('networkDownlinkMbps', 12.5));
        expect(snapshot['device'], containsPair('networkSaveData', true));
        JSAny? blocked() =>
            throw StateError('Browser denied connection information.');
        _define(
          _navigator,
          key,
          {'configurable': true, 'get': blocked.toJS}.jsify() as JSObject,
        );
        snapshot = await driver.collect('blocked');
        expect(snapshot['device'], contains('viewport'));
        expect(snapshot['device'], isNot(contains('networkEffectiveType')));
      } finally {
        if (original == null) {
          _delete(_navigator, key);
        } else {
          _define(_navigator, key, original);
        }
        await driver.release('hints');
        await driver.release('blocked');
      }
    },
  );
  test(
    'browser multipart preserves copied file bytes and repeated text',
    () async {
      final originalFetch = _fetch;
      _FormData? received;
      _fetch = ((JSString url, JSObject options) {
        received = _Options._(options).body;
        return Future<JSObject>.value(
          _Response('{}'.toJS, {'status': 200}.jsify() as JSObject),
        ).toJS;
      }).toJS;
      final backend = createRelayHttpBackend();
      try {
        final bytes = Uint8List.fromList([0, 255, 13, 10, 1, 42]);
        final file = RelayFile.bytes(
          bytes,
          filename: 'sample.txt',
          mimeType: 'text/plain',
        );
        bytes[0] = 99;
        final form = RelayFormData()
          ..append('tag', 'flutter')
          ..append('tag', '雪')
          ..append('empty', '')
          ..appendFile('attachment', file);
        await backend.send(
          Uri.parse('https://example.test/relay'),
          headers: {'X-Relay-Key': 'pk_test'},
          parts: form.snapshot(const RelayUploadLimits()),
          cancellation: RelayCancellationToken(),
          deadline: DateTime.now().add(const Duration(seconds: 5)),
          responseJson: true,
        );
        expect(received, isNotNull);
        expect(
          received!.getAll('tag'.toJS).toDart.map((value) => value.dartify()),
          ['flutter', '雪'],
        );
        expect(received!.getAll('empty'.toJS).toDart.single.dartify(), '');
        final uploaded = received!.file('attachment'.toJS)!;
        expect(uploaded.name.toDart, 'sample.txt');
        expect(uploaded.type.toDart, 'text/plain');
        expect(uploaded.size, 6);
        final buffer = await uploaded.arrayBuffer().toDart;
        expect(buffer.toDart.asUint8List(), [0, 255, 13, 10, 1, 42]);
      } finally {
        backend.close();
        _fetch = originalFetch;
      }
    },
  );
}
