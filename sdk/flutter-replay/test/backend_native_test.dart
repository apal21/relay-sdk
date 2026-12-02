import 'package:feedbackrelay_replay/src/backend_native.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'explicit initialization recovers and warmed freeze precedes formatting',
    () async {
      const channel = 'app.feedbackrelay/replay';
      const codec = StandardMethodCodec();
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      final calls = <String>[];
      var failReset = true;
      messenger.setMockMessageHandler(channel, (message) {
        final call = codec.decodeMethodCall(message!);
        calls.add(call.method);
        if (call.method == 'reset' && failReset) {
          failReset = false;
          return Future<ByteData?>.value(
            codec.encodeErrorEnvelope(code: 'temporary'),
          );
        }
        return Future<ByteData?>.value(
          codec.encodeSuccessEnvelope('native-id'),
        );
      });
      addTearDown(() => messenger.setMockMessageHandler(channel, null));

      await expectLater(
        createReplayBackend().invoke('create', {'fps': null}),
        throwsA(isA<PlatformException>()),
      );
      expect(calls, ['reset']);
      await createReplayBackend().invoke('create', {'fps': null});
      expect(calls, ['reset', 'reset', 'create']);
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
