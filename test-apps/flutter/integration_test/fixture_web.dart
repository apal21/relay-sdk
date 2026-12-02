import 'dart:convert';
import 'dart:js_interop';

@JS('fetch')
external JSPromise<_Response> _fetch(JSString url);

extension type _Response(JSObject _) implements JSObject {
  external JSBoolean get ok;
  external JSNumber get status;
  external JSPromise<JSString> text();
}

Future<Map<String, dynamic>> readFixture() async {
  final response = await _fetch('http://127.0.0.1:8787/_test/submissions'.toJS)
      .toDart
      .timeout(const Duration(seconds: 3));
  if (!response.ok.toDart)
    throw StateError('Test server returned ${response.status.toDartInt}.');
  final text = (await response.text().toDart.timeout(
    const Duration(seconds: 3),
  )).toDart;
  if (utf8.encode(text).length > 1024 * 1024)
    throw const FormatException('Fixture response exceeds 1 MiB.');
  return jsonDecode(text) as Map<String, dynamic>;
}

Future<bool> localUriExists(Uri uri) async {
  try {
    return (await _fetch(uri.toString().toJS).toDart
            .timeout(const Duration(seconds: 3)))
        .ok
        .toDart;
  } catch (_) {
    return false;
  }
}
