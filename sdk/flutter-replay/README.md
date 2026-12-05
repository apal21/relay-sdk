# Relay replay for Flutter

Optional silent H.264 MP4 replay for `feedbackrelay`. It retains up to ten seconds before `send` and attaches after event acceptance, replacing PNG. Your app owns the UI; no audio, gestures or player are added. Core works without this package's recording code.

## 1. Install and rebuild

From your app folder, add core and the optional replay package:

```sh
flutter pub add feedbackrelay:^0.1.1 feedbackrelay_replay:^0.1.0
```

This updates `pubspec.yaml` and downloads the packages from pub.dev. Rebuild native targets after adding the plugins. Native sources/resources and the web helper are included; no source checkout, Node.js or npm setup is needed. Do not also install standalone Swift/Kotlin SDKs. The package requires Flutter 3.44+/Dart 3.12+. Native recording needs iOS 15+ or Android API 26+; Android API 24–25 still sends data and omits replay. Your Flutter release can impose higher platform minimums. Desktop targets are unsupported.

iOS supports Flutter's default SwiftPM integration and CocoaPods. Use an Xcode version supported by your Flutter release.

## 2. Attach a recorder

Retain one recorder and pass it to your client:

```dart
import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:feedbackrelay_replay/feedbackrelay_replay.dart';
import 'package:flutter/widgets.dart';

late final RelayReplayRecorder replay;
late final RelayClient relay;

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  replay = RelayReplayRecorder(fps: 'auto');
  relay = RelayClient(
    teamId: 'YOUR_TEAM_ID',
    relayId: 'YOUR_RELAY_ID',
    publishableKey: 'YOUR_PUBLISHABLE_KEY',
    replay: replay,
  );
  runApp(MyApp()); // Your existing root widget.
}

Future<void> submitFeedback() async {
  try {
    final receipt = await relay.send({'message': 'Something went wrong'});
    // The event is accepted. Its video job may still be running.
  } on RelaySendException catch (failure) {
    // Handle failure of the main submission.
  }
}
```

Initialize during startup so history exists before an event. Default `auto` starts at one FPS and adapts between one and five. Fixed rates are integers from one to ten; invalid values, including zero, fall back to auto. History is fixed at ten seconds. All settings are local.

Native recording uses the active Flutter engine's app window/surface and OS encoders. Flutter web needs the same explicit capture source on the recorder and client:

```dart
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final capture = RelayCaptureSource();
  replay = RelayReplayRecorder(captureSource: capture);
  relay = RelayClient(
    teamId: 'YOUR_TEAM_ID',
    relayId: 'YOUR_RELAY_ID',
    publishableKey: 'YOUR_PUBLISHABLE_KEY',
    captureSource: capture,
    replay: replay,
  );
  runApp(RelayCaptureBoundary(source: capture, child: MyApp()));
}
```

Replace the first example's main with this version; keep its imports/retained client fields. The boundary changes no layout and adds no controls. After a completed frame, web reads the painted Flutter subtree directly, without reconstructing HTML or encoding each frame as PNG. Separate HTML/platform views can be absent; DOM private selectors do not mask Flutter canvas content. Browser replay API floors are Chrome/Edge 94+, Safari/iOS Safari 16.4+ and desktop Firefox 130+; Flutter may require newer browsers. Firefox Android replay is unavailable. HTTPS/localhost, WebCodecs and a runtime-validated H.264 encoder are required. Missing history, unsupported/protected capture, suspension or resource pressure can produce a shorter clip or omission. Replay never falls back to PNG.

Allow the packaged `packages/feedbackrelay_replay/assets/relay_replay.js` asset in your page's CSP `script-src`. Flutter resolves its URL using the configured `assetBase`, which can change its host/path. No external codec/CDN script is required.

`await replay.currentFps` returns the selected target or null while inactive/unavailable, not measured encoded/delivered FPS. Your app can display it; no FPS/vitals timeline is uploaded. See the [auto-FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules) for native differences and browser capture-cost adaptation.

## 3. Preview locally without sending

```dart
Future<void> previewRecording(Future<void> Function(Uri) useVideo) async {
  final preview = await replay.preview();
  try {
    final uri = preview.uri;
    if (uri == null) return; // preview.omitted explains unavailability.
    await useVideo(uri); // Your player/copy action; no SDK player is added.
  } finally {
    await preview.release();
  }
}
```

A preview exposes `uri`, `omitted`, `byteSize`, dimensions, duration and relative event offsets. It makes no Relay request. Its native file/web Blob URI is borrowed until release, clear, destroy or 60-second expiry. Keep the lease while playing, or copy media before release if playback outlives `useVideo`. Do not delete SDK files or revoke SDK URLs; clean up your own copies. A later send freezes separate history, and preview is not acceptance.

Only one preview can be pending/held. It shares the existing worker, lease and byte budgets. Missing history or busy resources produce an omission rather than another recorder. The core `onCollected` callback supplies JSON/PNG, never replay video.

## 4. Completion, retries and sharing

The main `send` waits for a valid event receipt. Replay then exports, requests a ticket, uploads binary MP4 and completes its separate attachment. Failures stay inside this media job; they cannot invalidate the receipt. The service must implement the [replay endpoints](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#optional-ten-second-replay). No replay record means unknown/unattached, not confirmed success or failure.

A send that fails before delivery starts, such as invalid data/context/fields, file preparation or local size limits, releases its frozen clip. Network/upload/finalization failures retain original history for a deliberate same-ID retry, up to 60 seconds from the original invocation. Retrying cancelled/unknown history omits video, never captures newer activity. Retries do not extend expiry; each media job has a 30-second deadline. No automatic retry, persistent queue or background service is added.

Share a recorder only across clients with the same backend, team, app identity and FPS policy. They can use different relay IDs; each submission uploads independently. Destroying one client releases its work without stopping the others' recorder. Conflicting capture scopes/policies can omit media instead of starting duplicate pipelines.

## 5. Clear or stop

```dart
Future<void> clearUserRecording() => replay.clear();
Future<void> stopRecording() => replay.destroy();
```

At logout/account changes, cancel old-user work, clear recording, clear identity context and discard saved retry IDs. A context update alone does not erase shared recording. Destroy a recorder only when no remaining client needs it; create a new recorder to record again. Backgrounding, orientation/source changes and protection reset rolling history. Already-frozen safe submissions can finish where the platform allows it.

Client-wide `screenshot: false` prohibits replay too. A send cannot override it. Per-send screenshot disabling also prohibits that occurrence's replay. Configuration is local and requests no server settings.

## Capture limits and privacy

Frames are at most 720 pixels on the longer edge, targeting 500 kbit/s. Flutter web raw frames also stay at or below one output pixel per logical pixel, independently of the sharper PNG capture. Each capture has a five-second waiting budget. The encoded ring is limited to 2 MiB; total SDK-retained encoded/media work to 8 MiB, with four media leases and one upload worker. Encoder/GPU allocations and host-owned copies are additional. Only one capture runs at a time; missed opportunities are skipped. Byte budgets can shorten clips, which start at a real keyframe and never include frames older than ten seconds.

No codec library, audio permission or screen-sharing prompt is added. Android honors `FLAG_SECURE`; video/graphics/platform surfaces can remain absent. Native images and Flutter canvas content are not automatically masked. DOM private selectors do not mask Flutter-rendered text. Keep the bundled privacy manifest, including elapsed in-app timing reason `35F9.1`; device boot time is not uploaded. Your app must decide what to record and provide required notice, consent and a recording indication. Apple requires these under [guideline 2.5.14](https://developer.apple.com/app-store/review/guidelines/#software-requirements).

## Contributor source setup

To test unpublished changes, prepare both packages from the repository root with Node.js 26/npm:

```sh
npm ci --prefix sdk/web
node sdk/flutter/tool/prepare.mjs
```

In a separate host app, replace the hosted dependencies with your checkout paths and override the addon's core dependency:

```yaml
dependencies:
  flutter:
    sdk: flutter
  feedbackrelay:
    path: /absolute/path/to/relay-sdk/sdk/flutter
  feedbackrelay_replay:
    path: /absolute/path/to/relay-sdk/sdk/flutter-replay
dependency_overrides:
  feedbackrelay:
    path: /absolute/path/to/relay-sdk/sdk/flutter
```

Replace the paths, run `flutter pub get`, then rebuild native targets. The addon declares `feedbackrelay: ^0.1.0`; source overrides are development tools, not published dependencies. Canonical capture/encoding sources live in the Swift/Kotlin SDKs; edit those and regenerate rather than maintaining implementation forks. Prepared packages build without sibling SDK folders.

Both iOS dependency managers use `ios/feedbackrelay_replay/Sources/feedbackrelay_replay/`, including generated `Native/` files/resources, with the SwiftPM manifest at `ios/feedbackrelay_replay/Package.swift`. Flutter injects the sibling `ios/FlutterFramework` engine package; it is excluded from Relay distribution.

After preparation, run `flutter pub get`, `flutter analyze` and `flutter test` from this package folder, one command at a time. Run `flutter test --platform chrome test/backend_web_test.dart` separately for browser initialization recovery. Run package/platform builds serially too. Verify actual playback and ready attachments separately from compilation. Cover keyframes/budgets, original-history retry, cancellation, shared clients, clear/destroy/late callbacks and file cleanup. No device/performance result is implied by these instructions. See [AGENTS.md](AGENTS.md), the [core guide](https://github.com/apal21/relay-sdk/blob/main/sdk/flutter/README.md) and [shared contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md). Licensed under the [Apache License 2.0](LICENSE).
