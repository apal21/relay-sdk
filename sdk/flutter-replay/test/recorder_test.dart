import 'dart:async';
import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:feedbackrelay_replay/src/backend_api.dart';
import 'package:feedbackrelay_replay/src/delivery.dart';
import 'package:feedbackrelay_replay/src/recorder.dart';
import 'package:flutter_test/flutter_test.dart';

const scope = RelayReplayScope(
  baseUrl: 'https://relay.example',
  teamId: 'team',
  relayId: 'contact',
  publishableKey: 'pk_test',
  appId: 'app.example',
  enabled: true,
);
const receipt = RelayReceipt(
  id: 'accepted',
  submissionId: 'submission',
  receivedAt: '2026-12-02T00:00:00Z',
);
final invokedAt = DateTime.now();
Map<String, Object?> video({bool web = false}) => {
  'uri': web ? 'blob:https://relay.example/clip' : 'file:///private/clip.mp4',
  'byteSize': 1000,
  'width': 720,
  'height': 360,
  'durationMs': 1000,
  'startedBeforeEventMs': 1500,
  'endedBeforeEventMs': 500,
};

final class Backend implements RelayReplayBackend {
  final calls = <(String, Map<String, Object?>)>[];
  Future<Object?> Function(String, Map<String, Object?>)? handler;
  bool web = false;
  int leases = 0;
  int count(String method) => calls.where((call) => call.$1 == method).length;
  @override
  Future<Object?> invoke(String method, Map<String, Object?> arguments) async {
    calls.add((method, Map.of(arguments)));
    if (handler != null) return handler!(method, arguments);
    return switch (method) {
      'create' => 'recorder',
      'attach' => 'owner-${count('attach')}',
      'freeze' || 'preview' => 'lease-${++leases}',
      'materialize' => video(web: web),
      'getCurrentFPS' => 2,
      _ => null,
    };
  }
}

Future<RelayReplayLease> freeze(
  RelayReplayAttachment owner, [
  String id = 'submission',
  bool retry = false,
  bool allowed = true,
]) => owner.freeze(id, invokedAt: invokedAt, isRetry: retry, allowed: allowed);

void main() {
  testWidgets('invalid FPS falls back to auto and current FPS is best effort', (
    tester,
  ) async {
    for (final fps in ['auto', 0, 11, 2.5, true]) {
      final backend = Backend();
      final recorder = RelayReplayRecorder.withBackend(backend, fps: fps);
      expect(await recorder.currentFps, 2);
      expect(backend.calls.first.$2['fps'], null);
      await recorder.destroy();
      expect(await recorder.currentFps, null);
    }
    final backend = Backend();
    final recorder = RelayReplayRecorder.withBackend(backend, fps: 10);
    expect(await recorder.currentFps, 2);
    expect(backend.calls.first.$2['fps'], 10);
    await recorder.destroy();
  });

  testWidgets('compatible clients share a recorder and detach independently', (
    tester,
  ) async {
    final backend = Backend();
    final recorder = RelayReplayRecorder.withBackend(backend);
    final first = await recorder.attach(scope);
    final second = await recorder.attach(
      const RelayReplayScope(
        baseUrl: 'https://relay.example/',
        teamId: 'team',
        relayId: 'errors',
        publishableKey: 'pk_other',
        appId: 'app.example',
        enabled: true,
      ),
    );
    await expectLater(
      recorder.attach(
        const RelayReplayScope(
          baseUrl: 'https://relay.example',
          teamId: 'another',
          relayId: 'contact',
          publishableKey: 'pk_test',
          appId: 'app.example',
          enabled: true,
        ),
      ),
      throwsArgumentError,
    );
    await first.detach();
    expect(backend.count('detach'), 1);
    expect(backend.count('destroy'), 0);
    expect(await recorder.currentFps, 2);
    await second.detach();
    await recorder.destroy();
    expect(backend.count('destroy'), 1);
  });

  testWidgets(
    'freeze precedes acceptance and retries reuse the original artifact',
    (tester) async {
      final backend = Backend();
      var attempts = 0;
      final recorder = RelayReplayRecorder.withBackend(
        backend,
        delivery: (scope, id, media, cancellation, deadline) async {
          attempts++;
          if (attempts == 1) throw StateError('Upload failed');
        },
      );
      final owner = await recorder.attach(scope), lease = await freeze(owner);
      expect(backend.count('freeze'), 1);
      expect(attempts, 0);
      expect(
        backend.calls
            .firstWhere((call) => call.$1 == 'freeze')
            .$2['invokedAtEpochMs'],
        invokedAt.millisecondsSinceEpoch,
      );
      await lease.accepted(receipt);
      await tester.pump();
      expect(attempts, 1);
      expect(backend.count('release'), 0);
      final retry = await freeze(owner, 'submission', true);
      expect(identical(lease, retry), true);
      await retry.accepted(receipt);
      await tester.pump();
      expect(attempts, 2);
      expect(backend.count('materialize'), 1);
      expect(backend.count('release'), 1);
      await recorder.destroy();
    },
  );

  testWidgets(
    'main failure keeps its lease and explicit retry returns the same lease',
    (tester) async {
      final backend = Backend();
      final recorder = RelayReplayRecorder.withBackend(backend);
      final owner = await recorder.attach(scope);
      final first = await freeze(owner);
      final retry = await freeze(owner, 'submission', true);
      expect(identical(first, retry), true);
      expect(backend.count('freeze'), 1);
      await recorder.destroy();
    },
  );

  testWidgets(
    'four leases share one worker and excess work is omitted immediately',
    (tester) async {
      final backend = Backend();
      final uploads = <Completer<void>>[];
      final recorder = RelayReplayRecorder.withBackend(
        backend,
        delivery: (scope, id, media, cancellation, deadline) {
          final upload = Completer<void>();
          uploads.add(upload);
          return upload.future;
        },
      );
      final owner = await recorder.attach(scope);
      for (var index = 0; index < 5; index++) {
        final id = 'send-$index';
        final lease = await freeze(owner, id);
        await lease.accepted(
          RelayReceipt(
            id: id,
            submissionId: id,
            receivedAt: receipt.receivedAt,
          ),
        );
      }
      await tester.pump();
      expect(backend.count('freeze'), 4);
      expect(uploads.length, 1);
      uploads.first.complete();
      await tester.pump();
      expect(uploads.length, 2);
      final closing = recorder.destroy();
      await tester.pump();
      uploads.last.complete();
      await closing;
      expect(backend.count('release'), 4);
    },
  );

  testWidgets(
    'capture prohibition sends an omission and never requests a new clip',
    (tester) async {
      final backend = Backend();
      final media = <Map<String, Object?>>[];
      final recorder = RelayReplayRecorder.withBackend(
        backend,
        delivery: (scope, id, value, cancellation, deadline) async {
          media.add(value);
        },
      );
      final owner = await recorder.attach(scope);
      final lease = await freeze(owner, 'submission', false, false);
      await lease.accepted(receipt);
      await tester.pump();
      expect(backend.count('freeze'), 0);
      expect(backend.count('materialize'), 0);
      expect(media.single['omitted'], 'capture-disabled');
      await recorder.destroy();
    },
  );

  testWidgets('expired retry never captures a newer recording', (tester) async {
    final backend = Backend();
    final media = <Map<String, Object?>>[];
    final recorder = RelayReplayRecorder.withBackend(
      backend,
      delivery: (scope, id, value, cancellation, deadline) async {
        media.add(value);
      },
    );
    final owner = await recorder.attach(scope);
    await freeze(owner);
    await tester.pump(const Duration(seconds: 61));
    final retry = await freeze(owner, 'submission', true);
    await retry.accepted(receipt);
    await tester.pump();
    expect(backend.count('freeze'), 1);
    expect(media.single['omitted'], 'retry-no-history');
    await recorder.destroy();
  });

  testWidgets('a delayed freeze retains only the original event lifetime', (
    tester,
  ) async {
    final backend = Backend();
    final recorder = RelayReplayRecorder.withBackend(backend);
    final owner = await recorder.attach(scope);
    await owner.freeze(
      'old',
      invokedAt: DateTime.now().subtract(const Duration(seconds: 50)),
      isRetry: false,
      allowed: true,
    );
    await tester.pump(const Duration(seconds: 11));
    expect(backend.count('release'), 1);
    await recorder.destroy();
  });

  testWidgets(
    'disabling an uploading retry waits for readers then discards the clip',
    (tester) async {
      final backend = Backend();
      final upload = Completer<void>();
      final values = <Map<String, Object?>>[];
      RelayCancellationToken? reader;
      final recorder = RelayReplayRecorder.withBackend(
        backend,
        delivery: (scope, id, value, cancellation, deadline) {
          values.add(value);
          reader = cancellation;
          return values.length == 1 ? upload.future : Future.value();
        },
      );
      final owner = await recorder.attach(scope);
      final first = await freeze(owner);
      await first.accepted(receipt);
      await tester.pump();
      final restricted = await freeze(owner, 'submission', true, false);
      expect(identical(first, restricted), true);
      expect(reader!.isCancelled, true);
      expect(backend.count('release'), 0);
      upload.completeError(StateError('Reader closed'));
      await tester.pump();
      expect(backend.count('release'), 1);
      await (await freeze(owner, 'submission', true)).accepted(receipt);
      await tester.pump();
      expect(values.last['omitted'], 'capture-disabled');
      expect(backend.count('materialize'), 1);
      await recorder.destroy();
    },
  );

  testWidgets(
    'clear cancels readers before releasing files and concurrent clear waits',
    (tester) async {
      final backend = Backend();
      final upload = Completer<void>();
      RelayCancellationToken? reader;
      final recorder = RelayReplayRecorder.withBackend(
        backend,
        delivery: (scope, id, value, cancellation, deadline) {
          reader = cancellation;
          return upload.future;
        },
      );
      final owner = await recorder.attach(scope);
      await (await freeze(owner)).accepted(receipt);
      await tester.pump();
      final clearing = recorder.clear();
      final second = recorder.clear();
      await tester.pump();
      expect(identical(clearing, second), true);
      expect(reader!.isCancelled, true);
      expect(backend.count('release'), 0);
      expect(backend.count('clear'), 0);
      await freeze(owner, 'during-clear');
      expect(backend.count('freeze'), 1);
      upload.completeError(StateError('Reader closed'));
      await clearing;
      expect(backend.count('release'), 1);
      expect(backend.count('clear'), 1);
      await recorder.destroy();
    },
  );

  testWidgets('a preview is borrowed, bounded and released once', (
    tester,
  ) async {
    final backend = Backend();
    final recorder = RelayReplayRecorder.withBackend(backend);
    await recorder.attach(scope);
    final pending = recorder.preview();
    await tester.pump();
    final preview = await pending;
    expect(preview.uri, Uri.parse('file:///private/clip.mp4'));
    expect(preview.byteSize, 1000);
    expect(preview.startedBeforeEventMs, 1500);
    expect(preview.endedBeforeEventMs, 500);
    expect((await recorder.preview()).omitted, 'resource-pressure');
    await preview.release();
    await preview.release();
    expect(backend.count('release'), 1);
    await recorder.destroy();
    expect((await recorder.preview()).omitted, 'destroyed');
  });

  testWidgets('clear waits for and releases a late frozen resource', (
    tester,
  ) async {
    final backend = Backend();
    final frozen = Completer<Object?>();
    backend.handler = (method, args) async => switch (method) {
      'create' => 'recorder',
      'attach' => 'owner',
      'freeze' => frozen.future,
      _ => null,
    };
    final recorder = RelayReplayRecorder.withBackend(backend);
    final owner = await recorder.attach(scope);
    await freeze(owner);
    final clearing = recorder.clear();
    await tester.pump();
    expect(backend.count('clear'), 0);
    frozen.complete('late-lease');
    await clearing;
    expect(backend.count('release'), 1);
    expect(backend.count('clear'), 1);
    await recorder.destroy();
  });

  testWidgets('late create timeout releases the orphaned native recorder', (
    tester,
  ) async {
    final backend = Backend();
    final created = Completer<Object?>();
    backend.handler = (method, args) async =>
        method == 'create' ? created.future : null;
    final recorder = RelayReplayRecorder.withBackend(backend);
    final fps = recorder.currentFps;
    await tester.pump(const Duration(seconds: 6));
    expect(await fps, null);
    created.complete('late-recorder');
    await tester.pump();
    expect(backend.count('destroy'), 1);
    await recorder.destroy();
  });

  testWidgets('a pending attachment survives clear and remains usable', (
    tester,
  ) async {
    final backend = Backend();
    final attached = Completer<Object?>();
    final cleared = Completer<Object?>();
    backend.handler = (method, args) async => switch (method) {
      'create' => 'recorder',
      'attach' => attached.future,
      'freeze' => 'new-lease',
      'clear' => cleared.future,
      _ => null,
    };
    final recorder = RelayReplayRecorder.withBackend(backend);
    final attaching = recorder.attach(scope);
    var ready = false;
    unawaited(
      attaching.then((_) {
        ready = true;
      }),
    );
    await tester.pump();
    final clearing = recorder.clear();
    attached.complete('late-owner');
    await tester.pump();
    expect(ready, false);
    cleared.complete(null);
    await clearing;
    final owner = await attaching;
    expect(backend.count('clear'), 1);
    expect(backend.count('detach'), 0);
    await freeze(owner);
    expect(backend.count('freeze'), 1);
    await recorder.destroy();
  });

  testWidgets('a pending attachment completed after destroy is detached', (
    tester,
  ) async {
    final backend = Backend();
    final attached = Completer<Object?>();
    backend.handler = (method, args) async => switch (method) {
      'create' => 'recorder',
      'attach' => attached.future,
      _ => null,
    };
    final recorder = RelayReplayRecorder.withBackend(backend);
    final attaching = recorder.attach(scope);
    final rejected = expectLater(attaching, throwsStateError);
    await tester.pump();
    await recorder.destroy();
    attached.complete('late-owner');
    await rejected;
    expect(backend.count('detach'), 1);
    expect(backend.count('destroy'), 1);
  });

  testWidgets(
    'web acceptance delegates HTTP without releasing the active browser job',
    (tester) async {
      final backend = Backend()..web = true;
      var nativeUploads = 0;
      final recorder = RelayReplayRecorder.withBackend(
        backend,
        web: true,
        delivery: (scope, id, media, cancellation, deadline) async {
          nativeUploads++;
        },
      );
      final owner = await recorder.attach(scope);
      for (var index = 0; index < 6; index++) {
        final id = 'web-$index';
        final lease = await freeze(owner, id);
        await lease.accepted(
          RelayReceipt(
            id: id,
            submissionId: id,
            receivedAt: receipt.receivedAt,
          ),
        );
        await tester.pump();
      }
      expect(backend.count('accepted'), 6);
      expect(backend.count('release'), 0);
      expect(nativeUploads, 0);
      await recorder.destroy();
    },
  );

  testWidgets(
    'a stricter web retry delivers the replacement omission with original timing',
    (tester) async {
      final backend = Backend()..web = true;
      final recorder = RelayReplayRecorder.withBackend(backend, web: true);
      final owner = await recorder.attach(scope);
      final original = DateTime.now();
      final first = await owner.freeze(
        'submission',
        invokedAt: original,
        isRetry: false,
        allowed: true,
      );
      final restricted = await owner.freeze(
        'submission',
        invokedAt: original.add(const Duration(seconds: 5)),
        isRetry: true,
        allowed: false,
      );
      expect(identical(first, restricted), true);
      final calls = backend.calls.where((call) => call.$1 == 'freeze').toList();
      expect(calls.length, 2);
      expect(calls.last.$2['allowed'], false);
      expect(
        calls.last.$2['invokedAtEpochMs'],
        original.millisecondsSinceEpoch,
      );
      expect(identical(await freeze(owner, 'submission', true), first), true);
      expect(backend.count('freeze'), 2);
      await restricted.accepted(receipt);
      await tester.pump();
      expect(
        backend.calls.firstWhere((call) => call.$1 == 'accepted').$2['leaseId'],
        'lease-2',
      );
      expect(backend.count('release'), 0);
      await recorder.destroy();
    },
  );

  test(
    'video descriptors reject invalid dimensions, timing and remote URLs',
    () {
      expect(validateVideo(video())['byteSize'], 1000);
      for (final changed in [
        <String, Object?>{'width': 721},
        {'height': 359},
        {'durationMs': 0},
        {'startedBeforeEventMs': 11000},
        {'endedBeforeEventMs': 1600},
        {'byteSize': 3 * 1024 * 1024},
        {'uri': 'https://example.test/video.mp4'},
      ]) {
        expect(
          () => validateVideo({...video(), ...changed}),
          throwsFormatException,
        );
      }
      expect(validateVideo({'omitted': '\u0000'})['omitted'], 'capture-failed');
      expect(
        validateVideo(video(web: true), web: true)['uri'],
        startsWith('blob:'),
      );
    },
  );
}
