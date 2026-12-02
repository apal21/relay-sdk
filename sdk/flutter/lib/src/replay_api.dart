import 'models.dart';

final class RelayReplayScope {
  const RelayReplayScope({
    required this.baseUrl,
    required this.teamId,
    required this.relayId,
    required this.publishableKey,
    required this.appId,
    required this.enabled,
  });
  final String baseUrl;
  final String teamId;
  final String relayId;
  final String publishableKey;
  final String appId;
  final bool enabled;
}

abstract interface class RelayReplayProvider {
  Future<RelayReplayAttachment> attach(RelayReplayScope scope);
}

abstract interface class RelayReplayAttachment {
  Future<RelayReplayLease> freeze(
    String submissionId, {
    required DateTime invokedAt,
    required bool isRetry,
    required bool allowed,
  });
  Future<void> detach();
}

abstract interface class RelayReplayLease {
  Future<void> accepted(RelayReceipt receipt);
  Future<void> cancel();
}
