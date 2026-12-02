import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';
import 'http_backend.dart';
import 'models.dart';
import 'multipart.dart';

RelayHttpBackend createRelayHttpBackend() => _IoBackend();

Future<Uint8List> relayReadFile(Uri uri, int expected, int limit) async {
  if (expected < 0 || expected > limit)
    throw const FormatException('Invalid file size.');
  final output = BytesBuilder(copy: false);
  await for (final bytes in _localFile(uri).openRead()) {
    if (output.length + bytes.length > expected)
      throw const FormatException('File size changed.');
    output.add(bytes);
  }
  if (output.length != expected)
    throw const FormatException('File size changed.');
  return output.takeBytes();
}

final class _IoBackend implements RelayHttpBackend {
  final _client = HttpClient()..connectionTimeout = const Duration(seconds: 30);
  @override
  void close() => _client.close(force: true);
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
    final remaining = deadline.difference(DateTime.now());
    if (remaining <= Duration.zero)
      throw TimeoutException('Relay request timed out.');
    if (cancellation.isCancelled)
      throw const RelaySendException(
        'cancelled',
        'The submission was cancelled.',
      );
    final remove = cancellation.listen(close);
    final timer = Timer(remaining, close);
    try {
      final request = await _client.postUrl(uri);
      request.followRedirects = false;
      request.bufferOutput = false;
      headers.forEach((key, value) => request.headers.set(key, value));
      if (json != null) {
        request.headers.set(HttpHeaders.contentTypeHeader, 'application/json');
        request.contentLength = json.length;
        request.add(json);
      } else {
        final random = Random.secure();
        final boundary =
            'relay-${List.generate(20, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
        final prepared = <(RelayPart, Uint8List)>[];
        var length = 0;
        for (final part in parts!) {
          final name = _quote(part.name);
          final file = part.file;
          final header = utf8.encode(
            '--$boundary\r\nContent-Disposition: form-data; name="$name"'
            '${file == null ? '' : '; filename="${_quote(file.filename)}"'}\r\n'
            '${file == null ? '' : 'Content-Type: ${file.mimeType}\r\n'}\r\n',
          );
          prepared.add((part, header));
          length +=
              header.length +
              (file == null ? utf8.encode(part.text!).length : part.byteSize!) +
              2;
        }
        final tail = utf8.encode('--$boundary--\r\n');
        request.headers.set(
          HttpHeaders.contentTypeHeader,
          'multipart/form-data; boundary=$boundary',
        );
        request.contentLength = length + tail.length;
        for (final entry in prepared) {
          if (cancellation.isCancelled)
            throw const RelaySendException(
              'cancelled',
              'The submission was cancelled.',
            );
          request.add(entry.$2);
          final part = entry.$1;
          if (part.file == null) {
            request.add(utf8.encode(part.text!));
          } else if (part.file!.bytes case final bytes?) {
            if (bytes.length != part.byteSize)
              throw const FormatException('File size changed.');
            request.add(bytes);
          } else {
            final file = _localFile(part.file!.uri!);
            if (await file.length() != part.byteSize)
              throw const FormatException('File size changed.');
            var read = 0;
            await request.addStream(
              file.openRead().map((bytes) {
                read += bytes.length;
                if (read > part.byteSize!)
                  throw const FormatException('File size changed.');
                return bytes;
              }),
            );
            if (read != part.byteSize)
              throw const FormatException('File size changed.');
          }
          request.add(const [13, 10]);
        }
        request.add(tail);
      }
      final response = await request.close();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        close();
        throw const HttpException('Relay request failed.');
      }
      if (!responseJson) {
        await response.listen((_) {}, onError: (Object _) {}).cancel();
        return null;
      }
      if (response.contentLength > 65536) {
        close();
        throw const FormatException('Relay response exceeds 64 KiB.');
      }
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in response) {
        if (bytes.length + chunk.length > 65536) {
          close();
          throw const FormatException('Relay response exceeds 64 KiB.');
        }
        bytes.add(chunk);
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
    }
  }
}

String _quote(String value) =>
    value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

File _localFile(Uri uri) {
  if (uri.scheme != 'file' ||
      (uri.host.isNotEmpty && uri.host.toLowerCase() != 'localhost') ||
      uri.hasPort ||
      uri.userInfo.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment) {
    throw const FormatException('Files must use a local file URI.');
  }
  return File.fromUri(uri.host.isEmpty ? uri : uri.replace(host: ''));
}
