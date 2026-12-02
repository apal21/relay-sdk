abstract interface class RelayReplayBackend {
  Future<Object?> invoke(String method, Map<String, Object?> arguments);
}
