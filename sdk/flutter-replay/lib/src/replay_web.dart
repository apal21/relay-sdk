import 'dart:async';
import 'dart:js_interop';
import 'dart:ui_web' as ui_web;

import 'package:feedbackrelay/feedbackrelay.dart';

import 'backend_api.dart';

RelayReplayBackend createReplayBackend({RelayCaptureSource? captureSource}) =>
    RelayReplayWebBackend(captureSource: captureSource);

final class RelayReplayWebBackend implements RelayReplayBackend {
  RelayReplayWebBackend({RelayCaptureSource? captureSource})
    : _source = captureSource {
    _ready = _create();
  }

  static Future<_Helper>? _loading;
  static Future<void>? _reset;
  final RelayCaptureSource? _source;
  late final Future<_Backend> _ready;
  _Backend? _backend;

  Future<_Backend> _create() async {
    final loading = _loading ??= _load();
    final _Helper helper;
    try {
      helper = await loading;
    } catch (_) {
      if (identical(_loading, loading)) _loading = null;
      rethrow;
    }
    final backend = helper.create(
      ((JSNumber edge, JSNumber deadline) => _capture(
        edge.toDartInt,
        deadline.toDartDouble.toInt(),
      ).toJS).toJS,
    );
    // A Flutter hot restart replaces Dart state without reloading the page.
    final reset = _reset ??= backend
        .invoke('reset', <String, Object?>{}.jsify() as JSObject)
        .toDart
        .then((_) {});
    try {
      await reset;
    } catch (_) {
      if (identical(_reset, reset)) _reset = null;
      rethrow;
    }
    _backend = backend;
    return backend;
  }

  Future<_Pixels?> _capture(int maxEdge, int deadlineMs) async {
    try {
      final frame = await _source?.capture(
        maxEdge: maxEdge,
        raw: true,
        deadline: DateTime.fromMillisecondsSinceEpoch(deadlineMs),
      );
      return frame == null
          ? null
          : _Pixels(
              bytes: frame.bytes.toJS,
              width: frame.width,
              height: frame.height,
            );
    } catch (_) {
      return null;
    }
  }

  @override
  Future<Object?> invoke(String method, Map<String, Object?> arguments) {
    final backend = _backend;
    return backend == null
        ? _ready.then((value) => _invoke(value, method, arguments))
        : _invoke(backend, method, arguments);
  }

  Future<Object?> _invoke(
    _Backend backend,
    String method,
    Map<String, Object?> arguments,
  ) => backend.invoke(method, arguments.jsify() as JSObject).toDart.then((
    result,
  ) {
    final value = result.dartify();
    // JS and Wasm can represent the same integer metadata with different num types.
    Object? integer(Object? value) =>
        value is num && value.isFinite && value == value.roundToDouble()
        ? value.toInt()
        : value;
    if (value is Map)
      return value.map((key, entry) => MapEntry(key as String, integer(entry)));
    return integer(value);
  });
}

Future<_Helper> _load() async {
  final existing = _helper;
  if (existing != null) return existing;
  final script = _document.createElement('script');
  final loaded = Completer<void>();
  final success = ((JSAny? _) {
    if (!loaded.isCompleted) loaded.complete();
  }).toJS;
  final failure = ((JSAny? _) {
    if (!loaded.isCompleted)
      loaded.completeError(StateError('Relay replay helper could not load.'));
  }).toJS;
  script.addEventListener('load', success);
  script.addEventListener('error', failure);
  try {
    script.src = ui_web.assetManager.getAssetUrl(
      'packages/feedbackrelay_replay/assets/relay_replay.js',
    );
    _document.head.appendChild(script);
    await loaded.future.timeout(const Duration(seconds: 5));
    final helper = _helper;
    if (helper == null) throw StateError('Relay replay helper is unavailable.');
    return helper;
  } finally {
    script.removeEventListener('load', success);
    script.removeEventListener('error', failure);
    script.remove();
  }
}

@JS('globalThis.RelayFlutterReplay')
external _Helper? get _helper;

extension type _Helper._(JSObject _) implements JSObject {
  external _Backend create(JSFunction capture);
}

extension type _Backend._(JSObject _) implements JSObject {
  external JSPromise<JSAny?> invoke(String method, JSObject arguments);
}

extension type _Pixels._(JSObject _) implements JSObject {
  external factory _Pixels({
    required JSUint8Array bytes,
    required int width,
    required int height,
  });
}

@JS('document')
external _Document get _document;

extension type _Document._(JSObject _) implements JSObject {
  external _Element get head;
  external _Script createElement(String name);
}

extension type _Element._(JSObject _) implements JSObject {
  external void appendChild(JSObject child);
}

extension type _Script._(JSObject _) implements JSObject {
  external set src(String value);
  external void addEventListener(String name, JSFunction callback);
  external void removeEventListener(String name, JSFunction callback);
  external void remove();
}
