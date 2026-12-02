import 'dart:typed_data';

final class RelayReceipt {
  const RelayReceipt({
    required this.id,
    required this.submissionId,
    required this.receivedAt,
  });
  final String id;
  final String submissionId;
  final String receivedAt;
  Map<String, Object?> toJson() => {
    'id': id,
    'submissionId': submissionId,
    'receivedAt': receivedAt,
  };
}

final class RelaySendException implements Exception {
  const RelaySendException(this.code, this.message, {this.submissionId});
  final String code;
  final String message;
  final String? submissionId;
  @override
  String toString() => 'RelaySendException [$code]: $message';
}

final class RelayUploadLimits {
  const RelayUploadLimits({
    this.maxFiles = 10,
    this.maxFileBytes = 3145728,
    this.maxTotalFileBytes = 3145728,
  });
  final int maxFiles;
  final int maxFileBytes;
  final int maxTotalFileBytes;
  Map<String, Object?> toJson() => {
    'maxFiles': maxFiles,
    'maxFileBytes': maxFileBytes,
    'maxTotalFileBytes': maxTotalFileBytes,
  };
}

final class RelayCollected {
  const RelayCollected(this.json, this.screenshot);
  final String json;
  final Uint8List? screenshot;
}

final class RelayCancellationToken {
  bool _cancelled = false;
  final _listeners = <void Function()>{};
  bool get isCancelled => _cancelled;
  void cancel() {
    if (_cancelled) return;
    _cancelled = true;
    final listeners = List<void Function()>.of(_listeners);
    _listeners.clear();
    for (final listener in listeners) {
      try {
        listener();
      } catch (_) {}
    }
  }

  void Function() listen(void Function() listener) {
    if (_cancelled) {
      try {
        listener();
      } catch (_) {}
      return () {};
    }
    _listeners.add(listener);
    return () => _listeners.remove(listener);
  }

  void check(String submissionId) {
    if (_cancelled)
      throw RelaySendException(
        'cancelled',
        'The submission was cancelled.',
        submissionId: submissionId,
      );
  }
}

final class RelayImage {
  const RelayImage({
    this.bytes,
    this.uri,
    required this.width,
    required this.height,
    required this.byteSize,
  });
  final Uint8List? bytes;
  final Uri? uri;
  final int width;
  final int height;
  final int byteSize;
  Map<String, Object?> toJson() => {
    'mimeType': 'image/png',
    'width': width,
    'height': height,
    'byteSize': byteSize,
  };
}

final class RelayFileInfo {
  const RelayFileInfo({required this.uri, required this.byteSize});
  final Uri uri;
  final int byteSize;
}
