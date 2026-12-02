import 'dart:convert';
import 'dart:typed_data';
import 'models.dart';

final class RelayFile {
  RelayFile._owned(this.bytes, this.filename, this.mimeType) : uri = null;
  RelayFile.bytes(
    Uint8List value, {
    required this.filename,
    this.mimeType = 'application/octet-stream',
  }) : bytes = Uint8List.fromList(value).asUnmodifiableView(),
       uri = null;
  RelayFile.uri(
    Uri value, {
    String? filename,
    this.mimeType = 'application/octet-stream',
  }) : uri = value,
       bytes = null,
       filename =
           filename ??
           (value.pathSegments.isEmpty ? 'file' : value.pathSegments.last);
  final String filename;
  final String mimeType;
  final Uint8List? bytes;
  final Uri? uri;
}

RelayFile relayOwnedBytes(Uint8List bytes, String filename, String mimeType) =>
    RelayFile._owned(bytes, filename, mimeType);

final class RelayFormData {
  final _parts = <RelayPart>[];
  RelayFormData append(String name, String value) {
    _parts.add(RelayPart.text(name, value));
    return this;
  }

  RelayFormData appendFile(String name, RelayFile file) {
    _parts.add(RelayPart.file(name, file, file.bytes?.length));
    return this;
  }

  List<RelayPart> snapshot(RelayUploadLimits limits) {
    validateUploadLimits(limits);
    if (_parts.length > 1000)
      throw const FormatException('At most 1,000 form parts are supported.');
    final result = List<RelayPart>.of(_parts);
    var textBytes = 0;
    for (final part in result) {
      validateMultipartText(part.name, 128);
      if (part.name.startsWith('_relay_'))
        throw const FormatException('The _relay_ field prefix is reserved.');
      textBytes += utf8.encode(part.name).length;
      if (part.file case final file?) {
        validateMultipartText(file.filename, 255);
        validateMultipartText(file.mimeType, 127);
        if (file.mimeType.isEmpty ||
            file.mimeType.codeUnits.any((c) => c < 32 || c > 126)) {
          throw const FormatException(
            'A file MIME type must use printable ASCII.',
          );
        }
        if (file.uri case final uri?) {
          if (!['file', 'content'].contains(uri.scheme) ||
              uri.hasQuery ||
              uri.hasFragment ||
              uri.userInfo.isNotEmpty) {
            throw const FormatException(
              'Files must use a local file/content URI.',
            );
          }
          validateMultipartText(uri.toString(), 65536);
        }
      } else {
        if (part.text!.length > 65536 - textBytes)
          throw const FormatException('Form names and text exceed 64 KiB.');
        validateUnicode(part.text!);
        textBytes += utf8.encode(part.text!).length;
      }
      if (textBytes > 65536)
        throw const FormatException('Form names and text exceed 64 KiB.');
    }
    validateFileSizes(result, limits, allowUnknown: true);
    return result;
  }
}

final class RelayPart {
  const RelayPart.text(this.name, String value)
    : text = value,
      file = null,
      byteSize = null;
  const RelayPart.file(this.name, RelayFile value, this.byteSize)
    : file = value,
      text = null;
  final String name;
  final String? text;
  final RelayFile? file;
  final int? byteSize;
  Map<String, Object?> preview() => {
    'name': name,
    if (file == null)
      'value': text
    else
      'file': {
        'name': file!.filename,
        'mimeType': file!.mimeType,
        'byteSize': byteSize,
      },
  };
}

void validateUploadLimits(RelayUploadLimits limits) {
  for (final value in [
    limits.maxFiles,
    limits.maxFileBytes,
    limits.maxTotalFileBytes,
  ]) {
    if (value < 0 || value > 9007199254740991)
      throw ArgumentError('Upload limits must be nonnegative safe integers.');
  }
}

void validateFileSizes(
  List<RelayPart> parts,
  RelayUploadLimits limits, {
  bool allowUnknown = false,
}) {
  var count = 0;
  var total = 0;
  for (final part in parts) {
    if (part.file == null) continue;
    if (++count > limits.maxFiles ||
        limits.maxFileBytes == 0 ||
        limits.maxTotalFileBytes == 0) {
      throw const FormatException(
        'Files are disabled or the file count limit was exceeded.',
      );
    }
    final size = part.byteSize;
    if (size == null && allowUnknown) continue;
    if (size == null || size < 0 || size > limits.maxFileBytes)
      throw const FormatException('A file exceeds its local size limit.');
    total += size;
    if (total > limits.maxTotalFileBytes)
      throw const FormatException(
        'Files exceed the combined local size limit.',
      );
  }
}

void validateUnicode(String value) {
  for (var i = 0; i < value.length; i++) {
    final c = value.codeUnitAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (++i >= value.length ||
          value.codeUnitAt(i) < 0xdc00 ||
          value.codeUnitAt(i) > 0xdfff) {
        throw const FormatException(
          'Multipart text must contain valid Unicode.',
        );
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw const FormatException('Multipart text must contain valid Unicode.');
    }
  }
}

void validateMultipartText(String value, int maxBytes) {
  if (value.length > maxBytes || value.contains(RegExp('[\r\n\x00]')))
    throw const FormatException('Invalid multipart name or metadata.');
  validateUnicode(value);
  if (utf8.encode(value).length > maxBytes)
    throw const FormatException('Multipart metadata is too long.');
}
