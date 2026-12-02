import 'dart:async';
import 'dart:js_interop';
import 'dart:typed_data';
import 'http_backend.dart';
import 'models.dart';
import 'multipart.dart';

@JS('fetch')
external JSPromise<_Response> _fetch(JSString input, JSObject options);
@JS('AbortController')
extension type _AbortController._(JSObject _) implements JSObject {
  external factory _AbortController();
  external JSObject get signal;
  external void abort();
}
@JS('FormData')
extension type _FormData._(JSObject _) implements JSObject {
  external factory _FormData();
  external void append(JSString name, JSAny value, [JSString? filename]);
}
@JS('Blob')
extension type _Blob._(JSObject _) implements JSObject {
  external factory _Blob(JSArray<JSAny> parts, JSObject options);
}
extension type _Response._(JSObject _) implements JSObject {
  external int get status;
  external _Headers get headers;
  external _Readable? get body;
}
extension type _Headers._(JSObject _) implements JSObject {
  @JS('get')
  external JSString? header(JSString name);
}
extension type _Readable._(JSObject _) implements JSObject {
  external _Reader getReader();
  external JSPromise<JSAny?> cancel();
}
extension type _Reader._(JSObject _) implements JSObject {
  external JSPromise<_ReadResult> read();
  external JSPromise<JSAny?> cancel();
}
extension type _ReadResult._(JSObject _) implements JSObject {
  external bool get done;
  external JSUint8Array? get value;
}

RelayHttpBackend createRelayHttpBackend() => _WebBackend();
Future<Uint8List> relayReadFile(Uri uri, int expected, int limit) async =>
    throw const FormatException('Web files must supply bytes.');

final class _WebBackend implements RelayHttpBackend {
  final _controllers = <_AbortController>{};
  bool _closed = false;
  void _abort(_AbortController value) {
    try {
      value.abort();
    } catch (_) {}
  }

  @override
  void close() {
    _closed = true;
    for (final controller in _controllers.toList()) {
      _abort(controller);
    }
  }

  @override
  Future<Uint8List?> send(
    Uri uri, {
    required Map<String, String> headers,
    Uint8List? json,
    List<RelayPart>? parts,
    required RelayCancellationToken cancellation,
    required DateTime deadline,
    required bool responseJson,
  }) async {
    if (_closed || cancellation.isCancelled)
      throw const RelaySendException(
        'cancelled',
        'The submission was cancelled.',
      );
    final remaining = deadline.difference(DateTime.now());
    if (remaining <= Duration.zero)
      throw TimeoutException('Relay request timed out.');
    final controller = _AbortController();
    _controllers.add(controller);
    final remove = cancellation.listen(() => _abort(controller));
    final timer = Timer(remaining, () => _abort(controller));
    _Reader? reader;
    try {
      JSAny body;
      if (json != null) {
        headers = {...headers, 'Content-Type': 'application/json'};
        body = json.toJS;
      } else {
        final form = _FormData();
        for (final part in parts!) {
          final file = part.file;
          if (file == null) {
            form.append(part.name.toJS, part.text!.toJS);
          } else {
            final bytes = file.bytes;
            if (bytes == null || bytes.length != part.byteSize)
              throw const FormatException('Web files must supply bytes.');
            final blob = _Blob(
              <JSAny>[Uint8List.fromList(bytes).toJS].toJS,
              {'type': file.mimeType}.jsify() as JSObject,
            );
            form.append(part.name.toJS, blob, file.filename.toJS);
          }
        }
        body = form;
      }
      final response = await _fetch(
        uri.toString().toJS,
        {
              'method': 'POST',
              'headers': headers,
              'body': body,
              'signal': controller.signal,
              'credentials': 'omit',
              'redirect': 'error',
            }.jsify()
            as JSObject,
      ).toDart;
      if (response.status < 200 || response.status >= 300)
        throw const FormatException('Relay request failed.');
      final stream = response.body;
      if (!responseJson) {
        if (stream != null) await stream.cancel().toDart;
        return null;
      }
      final declared = int.tryParse(
        response.headers.header('content-length'.toJS)?.toDart ?? '',
      );
      if (declared != null && declared > 65536)
        throw const FormatException('Relay response exceeds 64 KiB.');
      if (stream == null)
        throw const FormatException('Missing Relay response.');
      reader = stream.getReader();
      final bytes = BytesBuilder(copy: false);
      for (;;) {
        final chunk = await reader.read().toDart;
        if (chunk.done) break;
        final value = chunk.value?.toDart;
        if (value == null || bytes.length + value.length > 65536)
          throw const FormatException('Relay response exceeds 64 KiB.');
        bytes.add(Uint8List.fromList(value));
      }
      if (cancellation.isCancelled)
        throw const RelaySendException(
          'cancelled',
          'The submission was cancelled.',
        );
      return bytes.takeBytes();
    } finally {
      timer.cancel();
      remove();
      _controllers.remove(controller);
      try {
        if (reader != null) await reader.cancel().toDart;
      } catch (_) {}
      _abort(controller);
    }
  }
}
