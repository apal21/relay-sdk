import 'capture.dart';
import 'models.dart';

abstract interface class RelayPlatformDriver {
  Future<Map<String, Object?>> collect(
    String operationId, {
    String? appId,
    String? appVersion,
    String? appBuild,
  });
  Future<RelayImage?> capture(
    String operationId,
    DateTime deadline,
    RelayCaptureSource? source,
  );
  Future<List<RelayFileInfo>> inspectFiles(
    String operationId,
    List<Uri> uris,
    RelayUploadLimits limits,
  );
  Future<void> release(String operationId);
}
