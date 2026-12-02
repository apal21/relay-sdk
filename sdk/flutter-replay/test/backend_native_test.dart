import 'package:feedbackrelay_replay/src/backend_native.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'a warmed backend sends freeze before synchronous user formatting',
    () async {
      const channel = 'app.feedbackrelay/replay';
      const codec = StandardMethodCodec();
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      final calls = <String>[];
      messenger.setMockMessageHandler(channel, (message) {
        final call = codec.decodeMethodCall(message!);
        calls.add(call.method);
        return Future<ByteData?>.value(
          codec.encodeSuccessEnvelope('native-id'),
        );
      });
      addTearDown(() => messenger.setMockMessageHandler(channel, null));

      final backend = createReplayBackend();
      await backend.invoke('create', {'fps': null});
      expect(calls, ['reset', 'create']);
      calls.clear();
      final frozen = createReplayBackend().invoke('freeze', {
        'attachmentId': 'owner',
        'submissionId': 'submission',
        'invokedAtEpochMs': 1,
      });
      calls.add('format');
      expect(calls, ['freeze', 'format']);
      expect(await frozen, 'native-id');
    },
  );
}
