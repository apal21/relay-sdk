import 'dart:js_interop';

import 'capture.dart';
import 'models.dart';
import 'platform_api.dart';

RelayPlatformDriver createRelayPlatformDriver() => _WebPlatform();

final class _WebPlatform implements RelayPlatformDriver {
  final _operations = <String>{};

  @override
  Future<Map<String, Object?>> collect(
    String operationId, {
    String? appId,
    String? appVersion,
    String? appBuild,
  }) async {
    _operations.add(operationId);
    return {
      'app': {
        'id': appId ?? _read(() => Uri.base.origin) ?? 'flutter-web',
        if (appVersion != null) 'version': appVersion,
        if (appBuild != null) 'build': appBuild,
      },
      'device': _device(),
    };
  }

  @override
  Future<RelayImage?> capture(
    String operationId,
    DateTime deadline,
    RelayCaptureSource? source,
  ) async {
    if (source == null || !_operations.contains(operationId)) return null;
    final frame = await source.capture(
      maxEdge: 1600,
      raw: false,
      deadline: deadline,
    );
    if (frame == null || !_operations.contains(operationId)) return null;
    return RelayImage(
      bytes: frame.bytes,
      width: frame.width,
      height: frame.height,
      byteSize: frame.bytes.length,
    );
  }

  @override
  Future<List<RelayFileInfo>> inspectFiles(
    String operationId,
    List<Uri> uris,
    RelayUploadLimits limits,
  ) async {
    if (uris.isEmpty) return const [];
    throw const RelaySendException(
      'invalid-data',
      'Browser attachments must use RelayFile.bytes.',
    );
  }

  @override
  Future<void> release(String operationId) async =>
      _operations.remove(operationId);
}

T? _read<T>(T Function() read) {
  try {
    return read();
  } catch (_) {
    return null;
  }
}

double? _number(double Function() read, {bool zero = false}) {
  final value = _read(read);
  return value != null &&
          value.isFinite &&
          value.abs() <= 9007199254740991 &&
          (zero ? value >= 0 : value > 0)
      ? value
      : null;
}

String? _media(String name, List<String> values) {
  for (final value in values) {
    if (_read(() => _window.matchMedia('($name: $value)').matches) == true)
      return value;
  }
  return null;
}

Map<String, Object?> _device() {
  final values = <String, Object?>{};
  void put(String key, Object? value) {
    if (value != null) values[key] = value;
  }

  final width = _number(() => _window.innerWidth, zero: true);
  final height = _number(() => _window.innerHeight, zero: true);
  final scale = _number(() => _window.devicePixelRatio);
  if (width != null && height != null && scale != null) {
    values['viewport'] = {
      'width': width,
      'height': height,
      'scale': scale,
      'orientation': width > height ? 'landscape' : 'portrait',
    };
  }
  for (final entry in {
    'userAgent': _read(() => _window.navigator.userAgent),
    'language': _read(() => _window.navigator.language),
  }.entries) {
    if (entry.value?.isNotEmpty == true) put(entry.key, entry.value);
  }
  put('online', _read(() => _window.navigator.onLine));
  put(
    'hardwareConcurrency',
    _number(() => _window.navigator.hardwareConcurrency),
  );
  put('deviceMemoryGiB', _number(() => _window.navigator.deviceMemory));
  put(
    'maxTouchPoints',
    _number(() => _window.navigator.maxTouchPoints, zero: true),
  );
  put('screenWidth', _number(() => _window.screen.width));
  put('screenHeight', _number(() => _window.screen.height));
  put('screenAvailableWidth', _number(() => _window.screen.availWidth));
  put('screenAvailableHeight', _number(() => _window.screen.availHeight));
  put('colorDepth', _number(() => _window.screen.colorDepth));
  put('appearance', _media('prefers-color-scheme', ['light', 'dark']));
  put(
    'contrast',
    _media('prefers-contrast', ['more', 'less', 'custom', 'no-preference']),
  );
  put('pointer', _media('pointer', ['fine', 'coarse', 'none']));
  for (final entry in {
    'reducedMotion': ('prefers-reduced-motion', 'reduce', 'no-preference'),
    'forcedColors': ('forced-colors', 'active', 'none'),
    'hover': ('hover', 'hover', 'none'),
  }.entries) {
    final selected = _media(entry.value.$1, [entry.value.$2, entry.value.$3]);
    if (selected != null) put(entry.key, selected == entry.value.$2);
  }
  final direction = _read(() => _window.document.documentElement.dir);
  if (direction == 'ltr' || direction == 'rtl')
    put('layoutDirection', direction);
  final visual = _read(() => _window.visualViewport);
  if (visual != null) {
    final w = _number(() => visual.width),
        h = _number(() => visual.height),
        s = _number(() => visual.scale);
    if (w != null && h != null && s != null) {
      final viewport = <String, Object?>{'width': w, 'height': h, 'scale': s};
      for (final entry in {
        'offsetLeft': _read(() => visual.offsetLeft),
        'offsetTop': _read(() => visual.offsetTop),
      }.entries) {
        if (entry.value?.isFinite == true) viewport[entry.key] = entry.value;
      }
      values['visualViewport'] = viewport;
    }
  }
  put('secureContext', _read(() => _window.isSecureContext));
  put('crossOriginIsolated', _read(() => _window.crossOriginIsolated));
  final connection = _read(() => _window.navigator.connection);
  if (connection != null) {
    final type = _read(() => connection.effectiveType);
    if (['slow-2g', '2g', '3g', '4g'].contains(type)) {
      put('networkEffectiveType', type);
    }
    put('networkRttMs', _number(() => connection.rtt, zero: true));
    put('networkDownlinkMbps', _number(() => connection.downlink, zero: true));
    put('networkSaveData', _read(() => connection.saveData));
  }
  return values;
}

@JS('window')
external _Window get _window;

extension type _Window._(JSObject _) implements JSObject {
  external double get innerWidth;
  external double get innerHeight;
  external double get devicePixelRatio;
  external _Navigator get navigator;
  external _Screen get screen;
  external _Document get document;
  external _VisualViewport? get visualViewport;
  external bool get isSecureContext;
  external bool get crossOriginIsolated;
  external _MediaQuery matchMedia(String query);
}

extension type _Navigator._(JSObject _) implements JSObject {
  external String get userAgent;
  external String get language;
  external bool get onLine;
  external double get hardwareConcurrency;
  external double get deviceMemory;
  external double get maxTouchPoints;
  external _Connection? get connection;
}

extension type _Connection._(JSObject _) implements JSObject {
  external String get effectiveType;
  external double get rtt;
  external double get downlink;
  external bool get saveData;
}

extension type _Screen._(JSObject _) implements JSObject {
  external double get width;
  external double get height;
  external double get availWidth;
  external double get availHeight;
  external double get colorDepth;
}

extension type _Document._(JSObject _) implements JSObject {
  external _Element get documentElement;
}

extension type _Element._(JSObject _) implements JSObject {
  external String get dir;
}

extension type _MediaQuery._(JSObject _) implements JSObject {
  external bool get matches;
}

extension type _VisualViewport._(JSObject _) implements JSObject {
  external double get width;
  external double get height;
  external double get scale;
  external double get offsetLeft;
  external double get offsetTop;
}
