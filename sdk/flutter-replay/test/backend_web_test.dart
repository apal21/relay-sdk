@TestOn('browser')
library;

import 'dart:async';
import 'dart:js_interop';
import 'package:feedbackrelay_replay/src/replay_web.dart';
import 'package:flutter_test/flutter_test.dart';

@JS('globalThis')
external JSObject get _global;
@JS('globalThis.RelayFlutterReplay')
external JSObject? get _helper;
@JS('globalThis.RelayFlutterReplay')
external set _helper(JSObject? value);
@JS('Reflect.deleteProperty')
external bool _delete(JSObject object, JSString key);
@JS('document')
external _Document get _document;

extension type _Document._(JSObject _) implements JSObject {
  external _Head get head;
}

extension type _Head._(JSObject _) implements JSObject {
  external JSFunction get appendChild;
  external set appendChild(JSFunction value);
}

extension type _Script._(JSObject _) implements JSObject {
  external bool dispatchEvent(_Event event);
}

@JS('Event')
extension type _Event._(JSObject _) implements JSObject {
  external factory _Event(String type);
}

void main() {
  test(
    'explicit initialization recovers after script and reset failures',
    () async {
      final original = _helper;
      final append = _document.head.appendChild;
      final calls = <String>[];
      var loads = 0;
      var failReset = true;
      _delete(_global, 'RelayFlutterReplay'.toJS);
      _document.head.appendChild = ((JSObject script) {
        loads++;
        scheduleMicrotask(
          () => _Script._(script).dispatchEvent(_Event('error')),
        );
        return script;
      }).toJS;
      try {
        await expectLater(
          createReplayBackend().invoke('create', {'fps': null}),
          throwsA(anything),
        );
        expect(loads, 1);
        final backend =
            {
                  'invoke': ((JSString method, JSObject arguments) {
                    calls.add(method.toDart);
                    if (method.toDart == 'reset' && failReset) {
                      failReset = false;
                      return Future<JSAny?>.error(
                        StateError('Temporary reset failure'),
                      ).toJS;
                    }
                    return Future<JSAny?>.value('native-id'.toJS).toJS;
                  }).toJS,
                }.jsify()
                as JSObject;
        _helper =
            {'create': ((JSFunction capture) => backend).toJS}.jsify()
                as JSObject;
        await expectLater(
          createReplayBackend().invoke('create', {'fps': null}),
          throwsA(anything),
        );
        expect(calls, ['reset']);
        final recovered = createReplayBackend();
        expect(await recovered.invoke('create', {'fps': null}), 'native-id');
        expect(calls, ['reset', 'reset', 'create']);
        calls.clear();
        final frozen = recovered.invoke('freeze', {'attachmentId': 'owner'});
        calls.add('format');
        expect(calls, ['freeze', 'format']);
        expect(await frozen, 'native-id');
        expect(loads, 1);
      } finally {
        _document.head.appendChild = append;
        if (original == null) {
          _delete(_global, 'RelayFlutterReplay'.toJS);
        } else {
          _helper = original;
        }
      }
    },
  );
}
