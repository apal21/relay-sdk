import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:relay_flutter_test/main.dart';

import 'fixture.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  late RelayDemoController demo;
  setUp(() {
    demo = RelayDemoController();
  });
  tearDown(() async {
    await demo.shutdown();
  });

  String diagnostics() {
    final record = demo.records.isEmpty ? 'none' : demo.records.last;
    return 'status=${demo.status}; result=${demo.result}; pending=${demo.pending}; '
        'previewStatus=${demo.previewStatus}; previewBusy=${demo.previewBusy}; '
        'omitted=${demo.preview?.omitted}; currentFps=${demo.currentFps}; '
        'playerValue=${demo.player?.value}; '
        'lastRecord=${record.length > 2048 ? record.substring(0, 2048) : record}';
  }

  Future<void> open(WidgetTester tester) async {
    await tester.pumpWidget(RelayDemoRoot(controller: demo));
    await waitFor(tester, () => demo.ready, 'initial connection');
  }

  Future<void> connect(WidgetTester tester, String relay) async {
    await fill(tester, 'test.relay', relay);
    await tap(tester, 'test.connect');
    await waitFor(
      tester,
      () => demo.ready && demo.relayId == relay,
      'relay $relay',
      diagnostics: () =>
          'status=${demo.status}; relay=${demo.relayId}; ready=${demo.ready}; '
          'connecting=${demo.connecting}; relayInput='
          '${tester.widget<TextField>(find.byKey(const ValueKey('test.relay'))).controller?.text}; '
          'applyEnabled=${tester.widget<OutlinedButton>(find.byKey(const ValueKey('test.connect'))).onPressed != null}',
    );
  }

  Future<Map<String, dynamic>> accepted(
    WidgetTester tester, {
    String control = 'test.send',
  }) async {
    final previousResult = demo.result;
    await tap(tester, control);
    await waitFor(
      tester,
      () =>
          !demo.pending &&
          demo.status.startsWith('Accepted:') &&
          demo.result != previousResult,
      'accepted receipt',
      diagnostics: diagnostics,
    );
    final id =
        (jsonDecode(demo.result) as Map<String, dynamic>)['submissionId'];
    final rows = (await readFixture())['submissions'] as List<dynamic>;
    final row = rows.cast<Map<String, dynamic>>().singleWhere(
      (row) =>
          (row['submission'] as Map<String, dynamic>)['submissionId'] == id,
    );
    expect(tester.takeException(), isNull);
    return row;
  }

  testWidgets(
    '1. Exact JSON, diagnostics, battery and real local/uploaded PNG',
    (tester) async {
      await open(tester);
      final body =
          (await accepted(tester))['submission'] as Map<String, dynamic>;
      expect(body['kind'], 'data');
      expect(body['sdk'], containsPair('name', 'feedbackrelay'));
      expect(body['sdk'], containsPair('version', '0.1.1'));
      expect(body['sdk'], containsPair('platform', 'flutter'));
      final data = body['data'] as Map<String, dynamic>;
      expect(data['count'], 0);
      expect(data['enabled'], false);
      expect(data['empty'], isNull);
      expect(data['items'], [
        0,
        false,
        null,
        'sample',
        {'amount': 12.5},
      ]);
      final device = body['device'] as Map<String, dynamic>;
      expect(device, isNotEmpty);
      if (kIsWeb) {
        expect(device.containsKey('batteryLevel'), false);
        expect(device.containsKey('networkType'), false);
      } else {
        expect(device['osName'], isIn(['Android', 'iOS']));
        expect(device['memoryTotalBytes'], greaterThan(0));
      }
      final level = device['batteryLevel'];
      expect(
        demo.battery,
        level is num ? '${(level * 100).round()}%' : 'Unavailable',
      );
      expect(
        (body['screenshot'] as Map<String, dynamic>)['byteSize'],
        greaterThan(0),
      );
      expect(demo.screenshot, isNotNull);
      await assertFlutterPixels(demo.screenshot!);
      expect(demo.records.single, contains(body['submissionId'] as String));
      expect(demo.records.single, isNot(contains('pk_local_test')));
    },
  );

  testWidgets('2. Strings, caught errors with stacks and circular objects', (
    tester,
  ) async {
    await open(tester);
    await choose(tester, DemoSample.text);
    var body = (await accepted(tester))['submission'] as Map<String, dynamic>;
    expect(body['kind'], 'data');
    expect(body['data'], 'Synthetic Flutter feedback');
    await choose(tester, DemoSample.error);
    body = (await accepted(tester))['submission'] as Map<String, dynamic>;
    expect(body['kind'], 'diagnostic');
    expect(body['data'], containsPair('type', 'error'));
    final error =
        (body['data'] as Map<String, dynamic>)['value'] as Map<String, dynamic>;
    expect(error['message'], contains('Synthetic checkout failure'));
    expect(error['stack'], isNotEmpty);
    await choose(tester, DemoSample.cycle);
    body = (await accepted(tester))['submission'] as Map<String, dynamic>;
    expect(
      ((body['data'] as Map<String, dynamic>)['value']
          as Map<String, dynamic>)['self'],
      {r'$ref': '#'},
    );
    expect(jsonEncode(body), isNot(contains('synthetic-secret')));
  });

  testWidgets('3. Multipart fields, repeated names and exact file bytes', (
    tester,
  ) async {
    await open(tester);
    await choose(tester, DemoSample.multipart);
    final row = await accepted(tester);
    expect(row['encoding'], 'multipart');
    final body = row['submission'] as Map<String, dynamic>;
    expect((body['data'] as Map<String, dynamic>)['tag'], [
      'flutter',
      'synthetic',
    ]);
    final files = body['attachments'] as List<dynamic>;
    expect(files, hasLength(1));
    expect(files.single, {
      'field': 'attachment',
      'name': 'sample.txt',
      'mimeType': 'text/plain',
      'byteSize': 6,
      'sha256':
          '8064135ba6d1f1f606f05eae6a735e297e46720377440bd71c137235789fd594',
    });
    expect(demo.records.single, contains('sample.txt'));
    expect(demo.records.single, isNot(contains('file://')));
  });

  testWidgets('4. Local screenshot restrictions and protected Android window', (
    tester,
  ) async {
    await open(tester);
    await toggle(tester, 'test.skipCapture', true);
    expect(
      (await accepted(tester))['submission'],
      isNot(contains('screenshot')),
    );
    expect(demo.screenshot, isNull);
    await toggle(tester, 'test.skipCapture', false);
    await toggle(tester, 'test.allowCapture', false);
    await tap(tester, 'test.connect');
    await waitFor(
      tester,
      () => demo.ready && !demo.captureAllowed,
      'global capture restriction',
    );
    expect(
      (await accepted(tester))['submission'],
      isNot(contains('screenshot')),
    );
    await toggle(tester, 'test.allowCapture', true);
    await tap(tester, 'test.connect');
    await waitFor(
      tester,
      () => demo.ready && demo.captureAllowed,
      'capture restored',
    );
    if (demo.canProtectWindow) {
      await toggle(tester, 'test.secure', true);
      await waitFor(tester, () => demo.secureWindow, 'FLAG_SECURE enabled');
      expect(
        (await accepted(tester))['submission'],
        isNot(contains('screenshot')),
      );
      expect(demo.screenshot, isNull);
      await toggle(tester, 'test.secure', false);
      await waitFor(tester, () => !demo.secureWindow, 'FLAG_SECURE disabled');
    }
    expect((await accepted(tester))['submission'], contains('screenshot'));
  });

  testWidgets(
    '5. Local failure preview, same-ID retries, upload recovery and cancellation',
    (tester) async {
      await open(tester);
      await connect(tester, 'fail-once');
      await tap(tester, 'test.send');
      await waitFor(
        tester,
        () => demo.status.startsWith('Error [delivery]'),
        'intentional delivery failure',
      );
      final failed = demo.result.substring('Submission ID: '.length);
      expect(demo.records, hasLength(1));
      expect(demo.screenshot, isNotNull);
      expect(
        ((await accepted(tester, control: 'test.retry'))['submission']
            as Map<String, dynamic>)['submissionId'],
        failed,
      );
      await connect(tester, 'upload-fail');
      await tap(tester, 'test.send');
      await waitFor(
        tester,
        () => demo.status.startsWith('Error [delivery]'),
        'intentional screenshot upload failure',
      );
      final upload = demo.result.substring('Submission ID: '.length);
      expect(demo.screenshot, isNotNull);
      await toggle(tester, 'test.skipCapture', true);
      final body =
          (await accepted(tester, control: 'test.retry'))['submission']
              as Map<String, dynamic>;
      expect(body['submissionId'], upload);
      expect(body.containsKey('screenshot'), false);
      await connect(tester, 'wait');
      await tap(tester, 'test.send');
      await waitFor(tester, () => demo.pending, 'pending send');
      await tap(tester, 'test.cancel');
      await waitFor(
        tester,
        () => demo.status.startsWith('Error [cancelled]'),
        'cancelled result',
      );
      expect(demo.ready, true);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('6. Separate relay clients and strict custom-context handling', (
    tester,
  ) async {
    await open(tester);
    await tap(tester, 'test.clearContext');
    expect(
      ((await accepted(tester))['submission']
          as Map<String, dynamic>)['context'],
      isEmpty,
    );
    await toggle(tester, 'test.replaceContext', true);
    expect(
      ((await accepted(tester))['submission']
          as Map<String, dynamic>)['context'],
      {'source': 'flutter-test-app', 'scope': 'one-send'},
    );
    await toggle(tester, 'test.replaceContext', false);
    await tap(tester, 'test.context');
    await tap(tester, 'test.invalidContext');
    expect(demo.status, 'Invalid context rejected.');
    expect(
      ((await accepted(tester))['submission']
          as Map<String, dynamic>)['context'],
      containsPair('userId', 'synthetic-demo-user'),
    );
    await connect(tester, 'diagnostic');
    expect((await accepted(tester))['relayId'], 'diagnostic');
    await connect(tester, 'contact');
    expect((await accepted(tester))['relayId'], 'contact');
  });

  testWidgets(
    '7. Offline MP4 playback, automatic FPS, uploaded replay and cleanup',
    (tester) async {
      await open(tester);
      await assertRawCapture(tester, demo);
      await fill(tester, 'test.url', 'http://127.0.0.1:1');
      await toggle(tester, 'test.replay', true);
      await fill(tester, 'test.fps', '1');
      await tap(tester, 'test.connect');
      await waitFor(
        tester,
        () => demo.ready && demo.currentFps == 1,
        'fixed 1 FPS recorder',
      );
      await pumpFor(tester, const Duration(milliseconds: 2800));
      final requestCount = ((await readFixture())['requests'] as List).length;
      final previewDeadline = DateTime.now().add(const Duration(seconds: 20));
      var lastOmission = '';
      while (DateTime.now().isBefore(previewDeadline)) {
        await tap(tester, 'test.preview');
        final remaining = previewDeadline.difference(DateTime.now());
        if (remaining <= Duration.zero) break;
        await waitFor(
          tester,
          () => !demo.previewBusy,
          'local preview attempt',
          timeout: remaining,
          diagnostics: diagnostics,
        );
        if (demo.preview != null && demo.player?.value.isInitialized == true)
          break;
        lastOmission = demo.previewStatus;
        expect(
          lastOmission,
          startsWith('Video unavailable:'),
          reason: diagnostics(),
        );
        debugPrint('Retrying local preview: $lastOmission');
        // Retry the host action after releasing unavailable media or its player.
        await tap(tester, 'test.clearPreview');
        await pumpFor(tester, const Duration(milliseconds: 400));
      }
      expect(
        demo.preview,
        isNotNull,
        reason:
            'No recorded clip within 20 seconds. $lastOmission ${diagnostics()}',
      );
      expect(demo.player?.value.isInitialized, true, reason: diagnostics());
      final clip = demo.preview!;
      expect(clip.omitted, isNull);
      expect(clip.uri, isNotNull);
      expect(clip.byteSize, greaterThan(0));
      expect(clip.durationMs, inInclusiveRange(1, 10000));
      expect(clip.width, inInclusiveRange(1, 720));
      expect(clip.height, inInclusiveRange(1, 720));
      final player = demo.player!, initialPosition = player.value.position;
      await waitFor(
        tester,
        () =>
            player.value.isPlaying &&
            player.value.size.width > 0 &&
            player.value.size.height > 0 &&
            (player.value.position - initialPosition).inMilliseconds.abs() >=
                100,
        'decoded video playback',
        diagnostics: diagnostics,
      );
      expect(player.value.size.width, greaterThan(0));
      expect(player.value.size.height, greaterThan(0));
      expect(player.value.duration.inMilliseconds, inInclusiveRange(1, 10000));
      expect(
        ((await readFixture())['requests'] as List).length,
        requestCount,
        reason: 'Offline preview must not call the server.',
      );
      final oldUri = clip.uri!;
      expect(
        await localUriExists(oldUri),
        true,
        reason: 'The live preview URI must be readable before release.',
      );
      await fill(tester, 'test.url', 'http://127.0.0.1:8787');
      await fill(tester, 'test.fps', 'auto');
      await tap(tester, 'test.connect');
      await waitFor(
        tester,
        () =>
            demo.ready &&
            demo.currentFps != null &&
            demo.currentFps! >= 1 &&
            demo.currentFps! <= 5,
        'automatic 1–5 FPS recorder',
      );
      expect(demo.player, isNull);
      expect(demo.preview, isNull);
      await waitForAsync(
        tester,
        () async => !await localUriExists(oldUri),
        'released native file or browser blob',
      );
      await pumpFor(tester, const Duration(milliseconds: 2800));
      final body =
          (await accepted(tester))['submission'] as Map<String, dynamic>;
      expect(body.containsKey('screenshot'), false);
      final replay = await readyReplay(tester, body['submissionId'] as String);
      final video = replay['video'] as Map<String, dynamic>;
      expect(video['mimeType'], 'video/mp4');
      expect(video['byteSize'], greaterThan(0));
      expect(video['durationMs'], inInclusiveRange(1, 10000));
      expect(video['width'], inInclusiveRange(1, 720));
      expect(video['height'], inInclusiveRange(1, 720));
      expect(replay['sha256'], matches(RegExp(r'^[0-9a-f]{64}$')));
      await tap(tester, 'test.clearReplay');
      await waitFor(
        tester,
        () => demo.status == 'Replay history cleared.',
        'clear history',
      );
      expect(demo.player, isNull);
      expect(demo.preview, isNull);
      await tap(tester, 'test.destroyReplay');
      await waitFor(
        tester,
        () => demo.status.startsWith('Recorder destroyed.'),
        'destroy recorder',
      );
      final after =
          (await accepted(tester))['submission'] as Map<String, dynamic>;
      expect(after.containsKey('screenshot'), false);
      await pumpFor(tester, const Duration(seconds: 1));
      expect(
        ((await readFixture())['replays'] as List).where(
          (dynamic row) => row['submissionId'] == after['submissionId'],
        ),
        isEmpty,
      );
      await tap(tester, 'test.destroy');
      await waitFor(tester, () => !demo.ready, 'destroy client');
      await tap(tester, 'test.context');
      await tap(tester, 'test.clearContext');
      expect(tester.takeException(), isNull);
      await toggle(tester, 'test.replay', false);
      await tap(tester, 'test.connect');
      await waitFor(tester, () => demo.ready, 'reconnect');
      expect((await accepted(tester))['submission'], contains('screenshot'));
    },
    timeout: const Timeout(Duration(minutes: 3)),
  );
}

Future<void> tap(WidgetTester tester, String key) async {
  final target = find.byKey(ValueKey(key));
  expect(target, findsOneWidget);
  await tester.ensureVisible(target);
  await settleInteraction(tester);
  final control = tester.widget(target);
  if (control is OutlinedButton) {
    expect(control.onPressed, isNotNull, reason: '$key is disabled.');
  }
  expect(target.hitTestable(), findsOneWidget, reason: '$key is obscured.');
  await tester.tap(target);
  await tester.pump(const Duration(milliseconds: 150));
}

Future<void> fill(WidgetTester tester, String key, String value) async {
  final target = find.byKey(ValueKey(key));
  await tester.ensureVisible(target);
  await tester.enterText(target, value);
  FocusManager.instance.primaryFocus?.unfocus();
  // Keep the test binding in sync so editing this same field can refocus it.
  tester.binding.focusedEditable = null;
  await settleInteraction(tester);
  expect(
    tester.widget<TextField>(target).controller?.text,
    value,
    reason: '$key did not retain its edited value.',
  );
}

Future<void> settleInteraction(WidgetTester tester) async {
  var stableFrames = 0;
  await waitFor(
    tester,
    () {
      final idle =
          tester.view.viewInsets.bottom == 0 &&
          tester
              .stateList<ScrollableState>(find.byType(Scrollable))
              .every((state) => !state.position.isScrollingNotifier.value);
      stableFrames = idle ? stableFrames + 1 : 0;
      return stableFrames >= 3;
    },
    'keyboard and scrolling to settle',
    timeout: const Duration(seconds: 5),
    diagnostics: () => 'keyboardInset=${tester.view.viewInsets.bottom}',
  );
}

Future<void> toggle(WidgetTester tester, String key, bool value) async {
  if (tester.widget<SwitchListTile>(find.byKey(ValueKey(key))).value != value)
    await tap(tester, key);
}

Future<void> choose(WidgetTester tester, DemoSample sample) async {
  await tap(tester, 'test.sample');
  final item = find.text(sample.label).last;
  await tester.ensureVisible(item);
  await tester.tap(item);
  await tester.pump(const Duration(milliseconds: 200));
}

Future<void> waitFor(
  WidgetTester tester,
  bool Function() condition,
  String description, {
  Duration timeout = const Duration(seconds: 25),
  String Function()? diagnostics,
}) async {
  await waitForAsync(
    tester,
    () async => condition(),
    description,
    timeout: timeout,
    diagnostics: diagnostics,
  );
}

Future<void> waitForAsync(
  WidgetTester tester,
  Future<bool> Function() condition,
  String description, {
  Duration timeout = const Duration(seconds: 10),
  String Function()? diagnostics,
}) async {
  final deadline = DateTime.now().add(timeout);
  while (DateTime.now().isBefore(deadline)) {
    await tester.pump(const Duration(milliseconds: 100));
    if (await condition()) return;
  }
  fail('Timed out waiting for $description. ${diagnostics?.call() ?? ''}');
}

Future<void> pumpFor(WidgetTester tester, Duration duration) async {
  final deadline = DateTime.now().add(duration);
  while (DateTime.now().isBefore(deadline)) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<Map<String, dynamic>> readyReplay(WidgetTester tester, String id) async {
  Map<String, dynamic>? result;
  await waitForAsync(
    tester,
    () async {
      final rows = (await readFixture())['replays'] as List<dynamic>;
      final matches = rows.cast<Map<String, dynamic>>().where(
        (row) => row['submissionId'] == id,
      );
      if (matches.isEmpty || matches.single['status'] == 'pending')
        return false;
      result = matches.single;
      return true;
    },
    'uploaded MP4 attachment for $id',
    timeout: const Duration(seconds: 35),
  );
  expect(
    result!['status'],
    'ready',
    reason: 'An omission is not a passed recording test.',
  );
  return result!;
}

Future<void> assertFlutterPixels(Uint8List png) async {
  expect(png.take(8), [137, 80, 78, 71, 13, 10, 26, 10]);
  final codec = await ui.instantiateImageCodec(png);
  try {
    final frame = await codec.getNextFrame();
    try {
      final bytes = (await frame.image.toByteData(
        format: ui.ImageByteFormat.rawRgba,
      ))!;
      var markerPixels = 0;
      for (var i = 0; i + 3 < bytes.lengthInBytes; i += 16) {
        if ((bytes.getUint8(i) - 37).abs() <= 2 &&
            (bytes.getUint8(i + 1) - 99).abs() <= 2 &&
            (bytes.getUint8(i + 2) - 235).abs() <= 2 &&
            bytes.getUint8(i + 3) > 240)
          markerPixels++;
      }
      expect(
        markerPixels,
        greaterThan(64),
        reason:
            'PNG must contain the blue Flutter marker, not a blank capture.',
      );
    } finally {
      frame.image.dispose();
    }
  } finally {
    codec.dispose();
  }
}

Future<void> assertRawCapture(
  WidgetTester tester,
  RelayDemoController demo,
) async {
  Uint8List? pixels;
  var width = 0, height = 0, completed = false;
  Object? failure;
  final capturing = demo.captureSource
      .capture(
        maxEdge: 720,
        raw: true,
        deadline: DateTime.now().add(const Duration(seconds: 5)),
      )
      .then<void>(
        (frame) {
          pixels = frame?.bytes;
          width = frame?.width ?? 0;
          height = frame?.height ?? 0;
          completed = true;
        },
        onError: (Object error) {
          failure = error;
          completed = true;
        },
      );
  await waitFor(
    tester,
    () => completed,
    'raw Flutter capture before recording',
    timeout: const Duration(seconds: 6),
  );
  await capturing;
  expect(failure, isNull);
  expect(width, inInclusiveRange(1, 720));
  expect(height, inInclusiveRange(1, 720));
  expect(pixels, isNotNull);
  expect(pixels!.length, width * height * 4);
  expect(pixels!.any((value) => value != 0), true);
}
