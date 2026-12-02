import 'dart:typed_data';
import 'models.dart';
import 'multipart.dart';

abstract interface class RelayHttpBackend {
  Future<Uint8List?> send(
    Uri uri, {
    required Map<String, String> headers,
    Uint8List? json,
    List<RelayPart>? parts,
    required RelayCancellationToken cancellation,
    required DateTime deadline,
    required bool responseJson,
  });
  void close();
}
