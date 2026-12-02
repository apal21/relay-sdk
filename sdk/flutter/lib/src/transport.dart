import 'dart:convert';
import 'dart:typed_data';
import 'data.dart';
import 'http_backend.dart';
import 'http_io.dart' if (dart.library.js_interop) 'http_web.dart';
import 'models.dart';
import 'multipart.dart';
import 'replay_api.dart';

Uri relayHttpUri(String value, {bool base = false}) {
  final uri = Uri.tryParse(value);
  if (uri == null ||
      !RegExp(r'^https?://', caseSensitive: false).hasMatch(value) ||
      !['https', 'http'].contains(uri.scheme) ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasFragment ||
      (base && uri.hasQuery)) {
    throw ArgumentError(
      'Relay requires an HTTP(S) URL without credentials, fragments or a base query.',
    );
  }
  if (uri.hasPort && (uri.port < 1 || uri.port > 65535))
    throw ArgumentError('Invalid Relay HTTP port.');
  return uri;
}

final class RelayTransport {
  RelayTransport(this.scope) : _backend = createRelayHttpBackend() {
    final base = relayHttpUri(
      scope.baseUrl,
      base: true,
    ).toString().replaceFirst(RegExp(r'/+$'), '');
    _endpoint =
        '$base/v1/sdk/teams/${Uri.encodeComponent(scope.teamId)}/relays/${Uri.encodeComponent(scope.relayId)}';
  }
  final RelayReplayScope scope;
  final RelayHttpBackend _backend;
  late final String _endpoint;
  void close() => _backend.close();

  Future<Map<String, Object?>> post(
    String suffix,
    Map<String, Object?> body, {
    required RelayCancellationToken cancellation,
    DateTime? deadline,
    List<RelayPart>? parts,
  }) async {
    if (suffix.isNotEmpty &&
        (!suffix.startsWith('/') ||
            suffix.contains('?') ||
            suffix.contains('#'))) {
      throw ArgumentError('Invalid Relay request suffix.');
    }
    final encoded = Uint8List.fromList(utf8.encode(relayJsonEncode(body)));
    if (encoded.length > 131072)
      throw const FormatException('Relay submission exceeds 128 KiB.');
    final result = await _backend.send(
      Uri.parse(_endpoint + suffix),
      headers: {'X-Relay-Key': scope.publishableKey},
      json: parts == null ? encoded : null,
      parts: parts == null
          ? null
          : [...parts, RelayPart.text('_relay_metadata', utf8.decode(encoded))],
      cancellation: cancellation,
      deadline: _deadline(deadline),
      responseJson: true,
    );
    final value = jsonDecode(utf8.decode(result!, allowMalformed: false));
    if (value is! Map<String, dynamic>)
      throw const FormatException('Invalid Relay response.');
    return Map<String, Object?>.from(value);
  }

  Future<void> uploadMultipart({
    required String url,
    required Map<String, String> fields,
    required RelayFile file,
    required int byteSize,
    required RelayCancellationToken cancellation,
    DateTime? deadline,
  }) async {
    validateMultipartText(file.filename, 255);
    validateMultipartText(file.mimeType, 127);
    if (byteSize <= 0 || (file.bytes != null && file.bytes!.length != byteSize))
      throw const FormatException('Invalid upload size.');
    final parts = <RelayPart>[];
    for (final entry in fields.entries) {
      validateMultipartText(entry.key, 128);
      validateUnicode(entry.value);
      parts.add(RelayPart.text(entry.key, entry.value));
    }
    parts.add(RelayPart.file('file', file, byteSize));
    await _backend.send(
      relayHttpUri(url),
      headers: {},
      parts: parts,
      cancellation: cancellation,
      deadline: _deadline(deadline),
      responseJson: false,
    );
  }

  DateTime _deadline(DateTime? deadline) {
    final limit = DateTime.now().add(const Duration(seconds: 30));
    return deadline != null && deadline.isBefore(limit) ? deadline : limit;
  }
}

RelayReceipt? relayReceipt(Map<String, Object?> value, String submissionId) {
  if (!value.containsKey('receipt')) return null;
  final receipt = value['receipt'];
  if (receipt is! Map ||
      receipt['id'] is! String ||
      (receipt['id'] as String).isEmpty ||
      receipt['submissionId'] != submissionId ||
      receipt['receivedAt'] is! String ||
      DateTime.tryParse(receipt['receivedAt'] as String) == null)
    throw const FormatException('Invalid Relay receipt.');
  return RelayReceipt(
    id: receipt['id'] as String,
    submissionId: submissionId,
    receivedAt: receipt['receivedAt'] as String,
  );
}
