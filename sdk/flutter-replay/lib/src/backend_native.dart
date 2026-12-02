import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:flutter/services.dart';
import 'backend_api.dart';

RelayReplayBackend createReplayBackend({RelayCaptureSource? captureSource}) =>
    _NativeBackend();

final class _NativeBackend implements RelayReplayBackend {
  static const _channel = MethodChannel('app.feedbackrelay/replay');
  static Future<void>? _reset;
  static bool _ready = false;

  static Future<void> _initialize() async {
    try {
      await _channel.invokeMethod<void>('reset');
      _ready = true;
    } catch (_) {
      _reset = null;
      rethrow;
    }
  }

  @override
  Future<Object?> invoke(String method, Map<String, Object?> arguments) {
    if (_ready) return _channel.invokeMethod<Object?>(method, arguments);
    return (_reset ??= _initialize()).then(
      (_) => _channel.invokeMethod<Object?>(method, arguments),
    );
  }
}
