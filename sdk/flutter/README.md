# Relay for Flutter

A headless SDK for Android, iOS and Flutter web. Build your form and error handling in your app, then call `send`. Relay adds no form, button, gesture listener or global error handler.

## Before you start

You need a team ID, relay ID and publishable key from a compatible service. The default API is `https://api.feedbackrelay.app`; set `baseUrl` for another compatible service. This package does not deploy a backend or create credentials.

The package requires Flutter 3.44+ and Dart 3.12+, including Flutter's built-in Kotlin support for Android plugins. Native core needs iOS 15+ or Android API 24+; optional Android replay records only on API 26+. Your Flutter release can require newer operating systems or browsers. Windows, macOS and Linux targets are not supported.

## 1. Install

This checkout prepares core version `0.1.1`, which is not published yet. The command below uses the current pub.dev release.

From your app folder, add the package:

```sh
flutter pub add feedbackrelay:^0.1.0
```

This updates `pubspec.yaml` and downloads the dependency from pub.dev. Rebuild native targets after adding the plugin. The package includes its native sources and resources; no source checkout, Node.js or npm setup is needed. Do not also install the standalone Swift/Kotlin SDKs or copy native files into your app.

iOS supports Flutter's default Swift Package Manager integration and CocoaPods. Use an Xcode version supported by your Flutter release.

## 2. Create a client and send

Initialize in your existing app startup and retain one client per relay. `MyApp` below is your existing root widget:

```dart
import 'package:feedbackrelay/feedbackrelay.dart';
import 'package:flutter/widgets.dart';

late final RelayClient relay;

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  relay = RelayClient(
    teamId: 'YOUR_TEAM_ID',
    relayId: 'YOUR_RELAY_ID',
    publishableKey: 'YOUR_PUBLISHABLE_KEY',
  );
  runApp(MyApp());
}

Future<void> submitFeedback(String message) async {
  try {
    final receipt = await relay.send({'message': message});
    // Show success only after this receipt arrives.
  } on RelaySendException catch (failure) {
    // Keep the input and failure.submissionId for an explicit retry.
    // Show your own delivery error when appropriate.
  }
}
```

Only the three credentials above are required. `appId` defaults to the native app identity or browser origin; override it when you need a stable source label. `appVersion` and `appBuild` are optional overrides. App identity and publishable keys are metadata/submission scope, not proof of app authenticity.

`send` returns a `Future<RelayReceipt>` with `id`, `submissionId` and `receivedAt`. The receipt confirms acceptance; collected data or a local preview does not. A client always uses its configured destination. Create a second client for a second relay.

## 3. Send errors and other data

Pass JSON, strings, errors or circular objects to the same method. There is no diagnostic flag:

```dart
Future<void> reportError(Object error, StackTrace stackTrace) async {
  try {
    await relay.send(error, stackTrace: stackTrace);
  } on RelaySendException catch (_) {
    // Reporting failure must not replace your app's own error recovery.
  }
}

Future<RelayReceipt> sendCircularExample() {
  final cycle = <String, Object?>{'screen': 'Checkout'};
  cycle['self'] = cycle;
  return relay.send(cycle);
}
```

Call `reportError(error, stackTrace)` from your existing catch block. Finite JSON stays exact; errors, cycles, dates and non-JSON values become bounded diagnostics with `$ref` cycle markers. Oversized valid JSON fails instead of being truncated.

Flutter release builds have no general object-field reflection. Unknown custom objects become type summaries; Relay does not call their getters or `toJson`. Pass a selected `Map<String, Object?>`, or explicitly call your own conversion, when you need those fields. Diagnostic summaries redact common credential keys. Exact JSON, context, fields, files and screenshots are not redacted.

## 4. Send fields and files

Use real multipart data for files:

```dart
import 'dart:convert';
import 'dart:typed_data';
import 'package:feedbackrelay/feedbackrelay.dart';

Future<RelayReceipt> submitForm() {
  final values = RelayFormData()
    ..append('message', 'Please check checkout')
    ..append('tag', 'checkout')
    ..append('tag', 'mobile')
    ..appendFile('attachment', RelayFile.bytes(
      Uint8List.fromList(utf8.encode('Notes')),
      filename: 'note.txt',
      mimeType: 'text/plain',
    ));
  return relay.send(values);
}
```

Read values from your own Flutter form/controllers; RelayFormData is transport data, not a widget. Order and repeated names are preserved. Text fields remain strings; choose a Map when values must retain JSON numeric/boolean types. File bytes stay binary. The SDK generates the multipart Content-Type and boundary. Caller field names starting `_relay_` are reserved and rejected. A top-level `RelayFile` uses the multipart field name `file`.

For an existing native file, use `RelayFile.uri(Uri.file('/path/to/note.txt'), filename: 'note.txt', mimeType: 'text/plain')`. Android content URIs need an existing readable host grant. The SDK opens no picker and requests no storage permission. Use byte attachments on web. Keep caller-owned files readable and unchanged through completion and retry; the SDK does not delete them.

`RelayUploadLimits` defaults to ten files, 3 MiB per file and 3 MiB combined. Override it locally through `uploadLimits`. Any zero disables files, including empty parts. The service always enforces its own actual-byte limits.

## 5. Context, retry and cancellation

`setContext({'userId': 'example-user'})` replaces stored context; `clearContext()` empties it. Per-send `context` replaces stored context for that send. Context must be a finite JSON object. Rejected context leaves the previous value intact. Data/context are copied for the send, so later edits do not change it.

For a deliberate retry, retain the original input, files and failed `RelaySendException.submissionId`, then call `relay.send(originalInput, submissionId: originalId)` on the same client/destination. New occurrences omit the ID. There is no automatic retry or persistent queue.

The client remembers capture permission for its 64 most recent new submission IDs. A retry cannot enable capture prohibited for the original occurrence. Unknown/evicted IDs omit capture conservatively; ordinary data can still be sent with the same ID.

With replay, validation, file-preparation or local-size failures before delivery release the frozen clip. Network/upload/finalization failures retain original history for up to 60 seconds from the first send. A same-ID retry with cancelled/unknown history omits video; it never captures newer activity.

```dart
Future<void> submitCancellable(RelayCancellationToken cancellation) async {
  try {
    await relay.send({'message': 'Example'}, cancellation: cancellation);
  } on RelaySendException catch (failure) {
    // failure.code is cancelled when cancellation wins.
  }
}
```

Create a new token for each action, retain it while pending, and call `cancellation.cancel()` from your own cancel action. Up to four sends can be active per client; excess work fails immediately. Destroy the client when permanently retiring its owner. Do not destroy an app-owned client on every screen rebuild or rotation. Cancellation cannot undo an accepted submission.

Operational failures use `RelaySendException` with `code`, `message` and an assigned submission ID when available. Await sends inside try/catch when your app needs their outcome. Invalid setup/context is explicit. Optional diagnostic/capture failures omit unavailable details; the SDK adds no error UI or global handler.

## Inspect local data and PNG

Use the optional per-send observer before any delivery request:

```dart
Future<RelayReceipt> sendWithInspection() => relay.send(
  {'message': 'Example'},
  onCollected: (collected) {
    // Use collected.json and collected.screenshot in your app's viewer.
  },
);
```

`RelayCollected.json` contains the envelope and, for multipart, ordered field/file descriptors. It contains no SDK credential, internal URI or binary bytes. Its optional `Uint8List` PNG is a host-owned copy of the actual selected screenshot; retaining or changing it does not change delivery. It is absent when capture fails/is disabled or replay replaces PNG. No second capture or server echo is used. The callback is not awaited; its throws/returned Future failures are contained. Collection can happen even when delivery later fails, but invalid input or early cancellation can fail before collection.

## Capture and Flutter web

Native capture uses the active Flutter engine's host window/surface. Android honors `FLAG_SECURE`. Capture is app-only and best effort, with a five-second waiting budget. Unsupported surfaces, backgrounding or a missing host can produce a data-only send. No native masking is added.

Flutter web needs an explicit source for painted Flutter content:

```dart
late final RelayClient relay;

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final capture = RelayCaptureSource();
  relay = RelayClient(
    teamId: 'YOUR_TEAM_ID',
    relayId: 'YOUR_RELAY_ID',
    publishableKey: 'YOUR_PUBLISHABLE_KEY',
    captureSource: capture,
  );
  runApp(RelayCaptureBoundary(source: capture, child: MyApp()));
}
```

Use the imports from the first example and replace its startup with this version. The boundary adds no controls or layout. After Flutter paints a frame, Relay reads that subtree's pixels directly; it does not reconstruct HTML. PNG uses the selected Flutter view's pixel ratio, capped at 2, and a maximum 1600-pixel longer edge. Separate HTML/platform views can be absent. DOM private selectors do not mask Flutter canvas content. Without a capture source, or if capture fails or exceeds five seconds, ordinary delivery continues without an image. Your app decides what it is safe to capture.

Set client-wide `screenshot: false` to prohibit PNG and replay. A per-send `screenshot: false` also disables them for that occurrence. A send cannot override a client-wide prohibition. No remote SDK settings are fetched. Native privacy manifests/network declarations must be preserved; no extra runtime permission prompt is added.

## Optional replay

The separate `feedbackrelay_replay` package adds up to ten seconds of silent H.264 MP4 instead of PNG. Video uploads after acceptance and cannot turn an accepted submission into a failure.

Browser replay API floors are Chrome/Edge 94+, Safari/iOS Safari 16.4+ and desktop Firefox 130+. Flutter's browser requirements can be higher. Firefox Android replay is unavailable. HTTPS/localhost and a runtime-validated H.264 encoder are required; version support alone does not guarantee encoding. The page's CSP must allow the packaged replay helper from its configured Flutter `assetBase`.

See the [replay guide](https://github.com/apal21/relay-sdk/blob/main/sdk/flutter-replay/README.md) for installation, auto/fixed FPS, offline preview, retries, sharing and cleanup. The host is responsible for required notice, consent and a recording indication. Apple requires explicit consent and a visual/audible recording indication under [guideline 2.5.14](https://developer.apple.com/app-store/review/guidelines/#software-requirements).

## Limits

Strict data and context are each limited to 64 KiB; the complete JSON envelope is limited to 128 KiB. Diagnostics are bounded to 32 KiB, eight levels and 500 values. JSON nesting is limited to 32 levels/10,000 values. PNG is limited to 8 MiB. A PNG upload failure fails the send rather than silently dropping an image; retry explicitly without capture when appropriate.

Use [the shared contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) for endpoints, fields, units and complete limits. Core device readings are permission-free, best effort snapshots, not background monitoring. Battery is a native 0–1 fraction and is absent on web. Browser connection estimates are included when provided; no speed test runs. Storage, location, device IDs and intercepted logs/traffic are excluded.

## Contributor source setup

To test unpublished changes, prepare a source checkout from the repository root:

```sh
npm ci --prefix sdk/web
node sdk/flutter/tool/prepare.mjs
```

These preparation tools require Node.js 26/npm, but add no app dependency. The command stages canonical native sources/resources and the replay web helper. In a separate host app, replace the hosted dependency with your checkout path and run `flutter pub get`:

```yaml
dependencies:
  flutter:
    sdk: flutter
  feedbackrelay:
    path: /absolute/path/to/relay-sdk/sdk/flutter
```

Prepared packages build without sibling SDK folders. Both iOS dependency managers use `ios/feedbackrelay/Sources/feedbackrelay/`, with generated canonical files under `Native/` and the SwiftPM manifest at `ios/feedbackrelay/Package.swift`. Flutter injects the sibling `ios/FlutterFramework` engine package; it is excluded from Relay distribution.

After preparation, run `node --test sdk/flutter/tool/prepare.test.mjs` from the repository root to check helper reload safety. Then run these from the package folder:

```sh
flutter pub get
flutter analyze
flutter test
flutter test --platform chrome test/capture_test.dart test/http_web_test.dart
```

Chrome is required for the last command; VM tests do not run the browser-only HTTP tests. Keep generated native copies in sync with the canonical Swift/Kotlin sources. Run package checks and platform builds serially. A successful build is not a device/playback/performance test. See [AGENTS.md](AGENTS.md) for maintenance rules. Licensed under the [Apache License 2.0](LICENSE).
