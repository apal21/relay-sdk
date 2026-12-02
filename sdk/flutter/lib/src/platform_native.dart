import 'package:flutter/services.dart';
import 'capture.dart';
import 'models.dart';
import 'platform_api.dart';

RelayPlatformDriver createRelayPlatformDriver() => _NativeDriver();

final class _NativeDriver implements RelayPlatformDriver {
  static const _channel = MethodChannel('app.feedbackrelay/sdk');
  static final Future<void> _ready = _reset();
  static Future<void> _reset() async {
    try {
      await _channel
          .invokeMethod<void>('reset')
          .timeout(const Duration(seconds: 1));
    } catch (_) {}
  }

  Future<Object?> _call(String method, Map<String, Object?> arguments) async {
    await _ready;
    return _channel.invokeMethod<Object?>(method, arguments);
  }

  @override
  Future<Map<String, Object?>> collect(
    String operationId, {
    String? appId,
    String? appVersion,
    String? appBuild,
  }) async {
    final result = await _call('collect', {
      'operationId': operationId,
      if (appId != null) 'appId': appId,
      if (appVersion != null) 'appVersion': appVersion,
      if (appBuild != null) 'appBuild': appBuild,
    });
    return result is Map ? Map<String, Object?>.from(result) : {};
  }

  @override
  Future<RelayImage?> capture(
    String operationId,
    DateTime deadline,
    RelayCaptureSource? source,
  ) async {
    final result = await _call('capture', {
      'operationId': operationId,
      'deadlineMs': deadline.millisecondsSinceEpoch,
    });
    if (result is! Map || result['uri'] is! String) return null;
    return RelayImage(
      uri: Uri.parse(result['uri'] as String),
      width: result['width'] as int,
      height: result['height'] as int,
      byteSize: result['byteSize'] as int,
    );
  }

  @override
  Future<List<RelayFileInfo>> inspectFiles(
    String operationId,
    List<Uri> uris,
    RelayUploadLimits limits,
  ) async {
    final result = await _call('inspectFiles', {
      'operationId': operationId,
      'uris': uris.map((uri) => uri.toString()).toList(),
      'uploadLimits': limits.toJson(),
    });
    if (result is! List || result.length != uris.length)
      throw const FormatException('Invalid file preparation result.');
    return result.map((item) {
      final value = item as Map;
      return RelayFileInfo(
        uri: Uri.parse(value['uri'] as String),
        byteSize: value['byteSize'] as int,
      );
    }).toList();
  }

  @override
  Future<void> release(String operationId) async {
    try {
      await _call('release', {
        'operationId': operationId,
      }).timeout(const Duration(seconds: 1));
    } catch (_) {}
  }
}
