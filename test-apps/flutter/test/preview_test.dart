import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:relay_flutter_test/main.dart';
import 'package:video_player_platform_interface/video_player_platform_interface.dart';

class _Player extends VideoPlayerPlatform {
  _Player(
    this.calls, {
    required this.autoInitialize,
    this.failDispose = false,
    this.size = const Size(320, 180),
  });
  final List<String> calls;
  final bool autoInitialize;
  final bool failDispose;
  final Size size;
  final events = StreamController<VideoEvent>();
  final listening = Completer<void>(),
      configuring = Completer<void>(),
      finishConfiguration = Completer<void>();
  final finishDispose = Completer<void>();
  @override
  Future<void> init() async {}
  @override
  Future<int?> createWithOptions(VideoCreationOptions options) async => 1;
  @override
  Stream<VideoEvent> videoEventsFor(int id) {
    listening.complete();
    if (autoInitialize)
      scheduleMicrotask(() {
        events.add(
          VideoEvent(
            eventType: VideoEventType.initialized,
            duration: const Duration(seconds: 1),
            size: size,
          ),
        );
      });
    return events.stream;
  }

  @override
  Future<void> setLooping(int id, bool looping) async {}
  @override
  Future<void> setVolume(int id, double volume) {
    if (volume == 0) {
      configuring.complete();
      return finishConfiguration.future;
    }
    return Future.value();
  }

  @override
  Future<void> pause(int id) async {}
  @override
  Future<void> setPlaybackSpeed(int id, double speed) async {}
  @override
  Future<Duration> getPosition(int id) async => Duration.zero;
  @override
  Future<void> play(int id) async {}
  @override
  Future<void> dispose(int id) async {
    calls.add('dispose-player');
    await finishDispose.future;
    await events.close();
    if (failDispose) throw StateError('Synthetic player disposal failure');
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final originalPlayer = VideoPlayerPlatform.instance;
  const replay = MethodChannel('app.feedbackrelay/replay');
  const core = MethodChannel('app.feedbackrelay/sdk');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  tearDown(() {
    VideoPlayerPlatform.instance = originalPlayer;
    messenger.setMockMethodCallHandler(replay, null);
    messenger.setMockMethodCallHandler(core, null);
  });

  test('missing player metadata releases the player and clip instead of showing a blank preview', () async {
    final calls = <String>[];
    var attached = false;
    messenger.setMockMethodCallHandler(
      core,
      (call) async => call.method == 'collect'
          ? {
              'app': {'id': 'test.host'},
              'device': {},
            }
          : null,
    );
    messenger.setMockMethodCallHandler(replay, (call) async {
      switch (call.method) {
        case 'create':
          return 'recorder';
        case 'attach':
          attached = true;
          return 'attachment';
        case 'preview':
          return 'lease';
        case 'materialize':
          return {
            'uri': 'file:///tmp/relay-preview.mp4',
            'byteSize': 1000,
            'width': 320,
            'height': 180,
            'durationMs': 1000,
            'startedBeforeEventMs': 1000,
            'endedBeforeEventMs': 0,
          };
        case 'release':
          calls.add('release-clip');
          return null;
        default:
          return null;
      }
    });
    final platform = _Player(calls, autoInitialize: true, size: Size.zero);
    platform.finishDispose.complete();
    VideoPlayerPlatform.instance = platform;
    final demo = RelayDemoController();
    addTearDown(demo.shutdown);
    await demo.connect(record: true).timeout(const Duration(seconds: 2));
    await _until(() => attached);
    await demo.previewRecording().timeout(const Duration(seconds: 2));
    expect(
      demo.previewStatus,
      startsWith('Video unavailable: player metadata'),
    );
    expect(demo.player, isNull);
    expect(demo.preview, isNull);
    expect(demo.previewBusy, false);
    expect(platform.configuring.isCompleted, false);
    expect(calls, ['dispose-player', 'release-clip']);
  });

  for (final (duringInitialization, failDisposal) in [
    (false, false),
    (true, false),
    (false, true),
  ]) {
    test(
      'clear cancels ${duringInitialization ? 'initialization' : 'player configuration'} before releasing its clip${failDisposal ? ' despite a disposal error' : ''}',
      () async {
        final calls = <String>[];
        var attached = false;
        messenger.setMockMethodCallHandler(
          core,
          (call) async => call.method == 'collect'
              ? {
                  'app': {'id': 'test.host'},
                  'device': {},
                }
              : null,
        );
        messenger.setMockMethodCallHandler(replay, (call) async {
          switch (call.method) {
            case 'create':
              return 'recorder';
            case 'attach':
              attached = true;
              return 'attachment';
            case 'preview':
              return 'lease';
            case 'materialize':
              return {
                'uri': 'file:///tmp/relay-preview.mp4',
                'byteSize': 1000,
                'width': 320,
                'height': 180,
                'durationMs': 1000,
                'startedBeforeEventMs': 1000,
                'endedBeforeEventMs': 0,
              };
            case 'release':
              calls.add('release-clip');
              return null;
            case 'detach':
              calls.add('detach-client');
              return null;
            case 'destroy':
              calls.add('destroy-recorder');
              return null;
            default:
              return null;
          }
        });
        final platform = _Player(
          calls,
          autoInitialize: !duringInitialization,
          failDispose: failDisposal,
        );
        VideoPlayerPlatform.instance = platform;
        final demo = RelayDemoController();
        addTearDown(() async {
          if (!platform.finishConfiguration.isCompleted)
            platform.finishConfiguration.complete();
          if (!platform.finishDispose.isCompleted)
            platform.finishDispose.complete();
          await demo.shutdown().timeout(const Duration(seconds: 2));
        });
        await demo.connect(record: true).timeout(const Duration(seconds: 2));
        await _until(() => attached);
        await Future<void>.delayed(Duration.zero);
        var finished = false;
        final work = demo.previewRecording().then((_) {
          finished = true;
        });
        await _until(
          () => duringInitialization
              ? platform.listening.isCompleted
              : platform.configuring.isCompleted,
        );

        if (failDisposal)
          demo.didChangeAppLifecycleState(ui.AppLifecycleState.inactive);
        final clearing = demo.clearPreview();
        await _until(() => calls.contains('dispose-player'));
        var secondClearFinished = false;
        final secondClear = demo.clearPreview().then((_) {
          secondClearFinished = true;
        });
        final shutdown = failDisposal ? demo.shutdown() : null;
        await Future<void>.delayed(Duration.zero);
        expect(
          secondClearFinished,
          false,
          reason: 'Concurrent clear must wait for the detached player to stop.',
        );
        expect(calls, isNot(contains('release-clip')));
        expect(calls, isNot(contains('detach-client')));
        expect(calls, isNot(contains('destroy-recorder')));
        platform.finishDispose.complete();
        await clearing.timeout(const Duration(seconds: 2));
        await secondClear.timeout(const Duration(seconds: 2));
        await shutdown?.timeout(const Duration(seconds: 2));
        await _until(() => finished);
        expect(calls.where((call) => call == 'dispose-player'), hasLength(1));
        expect(calls.where((call) => call == 'release-clip'), hasLength(1));
        expect(
          calls.indexOf('dispose-player'),
          lessThan(calls.indexOf('release-clip')),
        );
        expect(demo.player, isNull);
        expect(demo.preview, isNull);
        expect(demo.previewBusy, false);

        if (!platform.finishConfiguration.isCompleted)
          platform.finishConfiguration.complete();
        await work;
        await Future<void>.delayed(Duration.zero);
        expect(demo.player, isNull);
        expect(demo.preview, isNull);
        expect(demo.previewStatus, 'Local preview cleared.');
        await demo.shutdown();
        expect(
          calls.indexOf('dispose-player'),
          lessThan(calls.indexOf('detach-client')),
        );
        expect(
          calls.indexOf('dispose-player'),
          lessThan(calls.indexOf('destroy-recorder')),
        );
      },
    );
  }
}

Future<void> _until(bool Function() ready) async {
  final deadline = DateTime.now().add(const Duration(seconds: 2));
  while (DateTime.now().isBefore(deadline)) {
    if (ready()) return;
    await Future<void>.delayed(const Duration(milliseconds: 1));
  }
  fail('The controlled player operation did not settle.');
}
