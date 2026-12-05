# Flutter test app

A developer-owned Flutter screen for Android, iOS and the web. It uses published core `feedbackrelay` `0.1.1` and optional `feedbackrelay_replay` `0.1.0` from pub.dev.

The app shows the collected JSON, actual PNG and a playable local MP4. These previews come from the device before delivery; the server never sends them back. The current Flutter template's `material_ui` controls and `video_player` belong to this test app only. Neither is an SDK dependency.

## 1. Prepare

Use Flutter 3.50.1 / Dart 3.14 and the platform tools described by `flutter doctor`. This test host uses the current Material package; the SDKs support Flutter 3.44 / Dart 3.12 and do not depend on it. Run one platform at a time. Close the other emulators/simulators before starting the next.

Install the app's dependencies:

```sh
cd "/path/to/relay-sdk/test-apps/flutter"
flutter pub get
flutter devices
```

The hosted SDK packages include their native/browser sources; no Node/npm SDK preparation is needed. The separate test endpoint still uses Node.js.

This iOS host uses SwiftPM. If you previously disabled Flutter's SwiftPM integration, run `flutter config --enable-swift-package-manager` before `flutter pub get`.

Start the separate [test endpoint](../server/README.md) on port `8787`. Keep the default team `local-team`, key `pk_local_test` and relay `contact`. No AWS account or production backend is needed.

For Android, forward the local port after starting the device:

```sh
adb -s ANDROID_DEVICE_ID reverse tcp:8787 tcp:8787
```

Replace `ANDROID_DEVICE_ID` with its ID from `flutter devices` or `adb devices`. iOS Simulator and the browser can reach the Mac's loopback address directly. The default fixture listens only on the Mac’s loopback address; changing the URL to a LAN IP does not expose it. Physical-phone testing needs a separately reachable endpoint and local-network setup.

## 2. Run one app

Android or iOS:

```sh
flutter run -d DEVICE_ID
```

Browser:

```sh
flutter run -d chrome --web-hostname=127.0.0.1 --web-port=4174
```

Use port `4174` for the fixture's allowed browser origin. Stop the current run before switching platforms.

Apply connection after changing the URL, team, relay, key or recording settings. Select a data example and press Send data. Retry same submission uses the failed submission's original data, context and ID. New sends receive a new ID.

The screen covers nested JSON, strings, caught errors with stacks, circular objects and multipart data. The multipart sample has repeated `tag` fields and a six-byte `sample.txt`. Context controls replace, clear and reject non-finite values. Capture switches test both client-wide and per-send restrictions; Secure Android window tests `FLAG_SECURE` without a permission prompt.

Use `fail-once` for a failed delivery followed by a same-ID retry, `upload-fail` for screenshot failure, and `wait` for cancellation. Local JSON and PNG remain visible when delivery fails. An accepted receipt confirms the main submission; replay uploads separately.

## 3. Preview replay offline

Enable Record local replay, choose `1` or `auto`, and Apply connection. Wait a few seconds, then press Preview recording without sending. The selected FPS appears live; automatic mode chooses 1–5 FPS. The blue counter strip makes blank captures easy to identify.

Preview does not send a submission. To check offline behavior, change the URL to `http://127.0.0.1:1`, Apply connection, let recording start and preview again. Restore `http://127.0.0.1:8787` and Apply before testing delivery.

The player borrows the SDK's temporary file or browser blob. The host stops/disposes its player before releasing that media, on replacement, clear, background or shutdown. The preview also closes after 45 seconds. Replay is fixed at ten seconds and replaces PNG capture. Clear replay history and Destroy replay recorder are separate actions; Apply connection creates a new recorder.

If the player reports missing video details, the app releases that preview and asks you to try again. It does not show an unusable player as a ready recording.

Core submissions require Android API 24+ or iOS 15+. Android replay needs API 26+. Browser replay needs a secure context and a usable WebCodecs H.264 encoder; an unsupported encoder is not a passed video test. See the [core](../../sdk/flutter/README.md) and [replay](../../sdk/flutter-replay/README.md) guides for final supported versions and limitations. Desktop Flutter targets are outside this app's scope.

## 4. Run integration tests

The focused local player-cleanup tests need no endpoint or device: run `flutter test test/preview_test.dart` first.

Keep the fixture running. Android/iOS, one device at a time:

```sh
flutter test integration_test/relay_test.dart -d DEVICE_ID
```

For Chrome, install a ChromeDriver version compatible with the browser, put it on `PATH`, and start it in a separate terminal:

```sh
chromedriver --port=4444
```

Then run:

```sh
flutter drive --driver=test_driver/integration_test.dart --target=integration_test/relay_test.dart -d chrome --web-hostname=127.0.0.1 --web-port=4174
```

The suite uses Flutter's own `integration_test`/`flutter_test` packages and reads the fixture to check accepted payloads. The app itself never fetches those records. It does not reset the shared fixture.

Seven groups cover:

1. Exact JSON, diagnostics, battery, uploaded PNG and the blue Flutter pixels.
2. Strings, errors with stacks, cycles and diagnostic redaction.
3. Multipart fields, repeated names and exact file bytes.
4. Local capture restrictions and Android protected content.
5. Local failure previews, same-ID retries, upload recovery and cancellation.
6. Separate relay clients and context handling.
7. Offline MP4 playback, automatic FPS, accepted replay, clear/destroy and reconnection.

A replay omission fails the recording group. Browser battery and protected-window checks are not applicable. Actual OS backgrounding, rotation, process termination and physical-device performance need separate device checks; framework lifecycle simulation does not prove native cleanup.

With pub.dev core `0.1.1` and replay `0.1.0`, all seven integration groups passed on Pixel 10/Android 17/API 37, iPhone 18 Pro/iOS 27 Simulator and Chrome 158, one target at a time. Actual offline MP4 playback was asserted on all three. The final web rerun after the host guard also passed all seven groups.

Initial Android runs failed because the player reported `0×0` video dimensions. The host now rejects that preview and releases its player/media; the completed Android run used one bounded retry of local-preview preparation. This is test-app preview handling, not an SDK delivery retry. Four host-cleanup unit tests and 49 core VM regressions also passed; no new library was added.

The [verification record](../../sdk/VALIDATION.md) keeps media evidence and the earlier core/replay `0.1.0` checks separate. No physical phones, performance, other browsers or broad OS-lifecycle checks were run. A local playable clip alone is not proof of server acceptance.

## 5. Optional: test unpublished SDK changes

Use this only when developing the SDKs in this checkout. From the repository root, prepare the shared native/browser sources with Node.js 26 and npm:

```sh
npm ci --prefix sdk/web
node sdk/flutter/tool/prepare.mjs
```

Create `test-apps/flutter/pubspec_overrides.yaml` with:

```yaml
dependency_overrides:
  feedbackrelay:
    path: ../../sdk/flutter
  feedbackrelay_replay:
    path: ../../sdk/flutter-replay
```

The override file is ignored by Git. Run `flutter pub get` in this app's folder, then restart the app; rebuild after native SDK changes. Rerun preparation after changing shared native/browser SDK sources. To restore hosted packages, delete this override file and run `flutter pub get` again.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Delivery fails | Fixture health, URL, relay/key and Android port forwarding. The separate production backend uses a different contract. |
| Browser request is blocked | Use the exact `127.0.0.1:4174` app origin and the local fixture URL. |
| No PNG | Capture switches, protected window and the collected status. With replay selected, no PNG is expected. |
| No video | Recording is enabled/applied, valid FPS, a few seconds of foreground history, platform encoder support and the preview message. |
| FPS stays at one | Auto starts at one and can remain there under load. The displayed value is its selected target, not measured frame throughput. |
| Several devices are listed | Choose one with `-d DEVICE_ID`; do not run all platforms together. |
