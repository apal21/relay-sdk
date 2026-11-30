# Expo Relay test app

One app tests the React Native SDK from npm on Android/iOS and its web adapter in Expo Web. The host owns all form/status controls. No production backend, AWS account, EAS service or Expo account is needed. Expo Go is unsupported for native targets because Relay includes native code. Use synthetic data only.

## 1. Prepare

The app pins Expo 57.0.34, React Native 0.86.3 and React 19.2.3 with New Architecture. Use Node.js 26/npm.

- **Android:** an API 24+ target (API 26+ for replay recording), Android Studio/JDK 17, Platform 36, Build-Tools 36.0.0, NDK 27.1.12297006, CMake 3.22.1 and one emulator. Android Studio's SDK Manager installs these versions.
- **iOS:** macOS/Xcode, an installed iOS 16.4+ simulator and CocoaPods.
- **Web:** a desktop browser; native tools are not needed. Use the [browser API floors](../README.md#1-prepare-only-the-tools-you-need); replay additionally requires a working H.264 encoder. The pinned Expo host can have higher requirements than the standalone SDK.

For delivery tests, start the [local endpoint](../server/README.md) in a separate Terminal. Local video preview does not require it. Stop other runtimes/builds before running this app. Replace checkout paths with your own.

## 2. Install packages

```sh
cd "/path/to/relay-sdk/test-apps/expo"
npm ci
```

`npm ci` installs the locked app dependencies and published npm packages `@feedbackrelay/react-native@0.1.0`, `@feedbackrelay/react-native-replay@0.1.0` and `@feedbackrelay/web@0.1.0`. The web package is required by this host's `relay.web.ts` adapter. Do not install a standalone Swift/Kotlin SDK separately.

## 3. Android

Start one emulator; stop iOS. In this app folder:

```sh
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
npm run android
```

Use your actual tool paths. Expo generates/builds/installs the native app and starts Metro, its JavaScript server on port 8081. Repeat forwarding after emulator restart. If Metro for this project is already running, use `npm run android -- --no-bundler --port 8081` instead of starting another instance.

## 4. iOS

Stop Android. From the app folder:

```sh
xcrun simctl list devices available
npm run ios -- --device 'YOUR-INSTALLED-SIMULATOR-NAME'
```

Replace the name with one from the list, or use its UUID. Expo generates the project, installs pods, builds, installs and launches. If iOS asks to open Relay Expo Test, choose **Open**. Add `--no-bundler --port 8081` if reusing the same Metro instance. Wait for the app's Ready status; it confirms a client exists, not that the server accepted data.

Physical devices need their own signing/debugging and network configuration. Their localhost is not your computer's. Native screenshots are not automatically masked.

## 5. Expo Web

Stop mobile runtimes and native Metro first. From this folder:

```sh
npm run web
```

Open the local address shown by Expo, normally [http://localhost:8081](http://localhost:8081). This host's `relay.web.ts` adapter uses `@feedbackrelay/web` directly; it does not use a WebView or load a native module. Web diagnostics/capture differ from native. The endpoint allows this local web origin.

Expo Web also shows a real HTML POST action and an optional SDK enhancement for the same app-owned form. Try both: the normal action navigates to JSON, while enhancement sends real multipart FormData and stays in the app. Repeated tags and files remain multipart; reserved `_relay_` fields are stripped before the SDK send. Expo itself needs JavaScript to render its React page. Use the separate browser app's static HTML form to test an initial page with JavaScript disabled.

## 6. Exercise the controls

1. Keep the default local URL and relay `contact`; Apply connection. It binds a new client to the selected relay, cancels old work and clears retry state.
2. Fill the app's own form and Send form data. The same `send` automatically normalizes errors/circular/special objects and preserves exact JSON.
3. Send multipart text/files, then check that oversized JSON, unreadable files and reserved fields fail. Use two independent clients for the two-relay control and test the per-client four-send limit, then Cancel waiting work.
4. Test `fail-once`, `wait` and, with replay off, `upload-fail`. Retry same submission retains original input/ID; fresh sends get new IDs.
5. Test client-wide capture on Apply, per-send screenshot prohibition, context Replace/Clear and Destroy. Inspect the local collected records and their separate delivery status/receipt.

Enable Record local replay, choose auto or fixed 1–10 FPS, then Apply connection. Move or scroll before Send. The optional recorder is shared by the two-relay control, keeps at most 10 seconds and replaces PNG capture. Clear replay history and Destroy replay recorder are separate controls. Video uploads after event acceptance. Inspect replay separately from the event receipt. The fixture reports pending/ready/omitted states; failed best-effort requests can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Use replay-upload-fail/replay-complete-fail for background failure. Native uses @feedbackrelay/react-native-replay; Expo Web uses @feedbackrelay/web/replay. The separate HTML action never records replay.

The Auto/Fixed · N FPS readout refreshes about once per foreground second and shows unavailable when recording is inactive. It reports the selected capture target, not measured encoded/delivered FPS, and is not uploaded.

Use Preview recording after a few seconds of activity to play a local clip without Send; a new replay Send also starts this local preview automatically. It works without the Relay endpoint: no event, receipt or media download is involved. Missing history/unsupported encoding/busy resources show an omission. Native playback uses a host-owned cached copy and the test app's player; Expo Web uses one revocable object URL. Old previews are removed when replaced/cleared. Native battery displays the latest collected percentage or Unavailable; Expo Web always shows Unavailable. The player dependency belongs only to this test app, not the SDK.

The app keeps the latest five collected JSON records and displays actual PNG/video separately. Native Send copies the observer's PNG URI synchronously with File.copySync into a host-owned file before returning; Expo Web displays the Blob through its own image URL. A new replay Send starts local video preparation from existing history independently of delivery; retries keep the original video preview. Every SDK sender, including enhanced forms/independent clients/retries, uses the observer. No extra capture or server echo is needed. JSON stays binary/URI-free; local media survives delivery failure. Missing/prohibited capture shows unavailable. Plain HTML has no observer or local media.

For optional remote debugging, open [accepted records](http://127.0.0.1:8787/_test/submissions) manually. The app does not fetch them. Follow [TESTING.md](../TESTING.md) for expected behavior and limits. Options are local and sends do not fetch settings. There is no refresh, shake integration, SDK modal or dynamic form renderer. Web capture can use `data-relay-private`; native images have no automatic redaction.

## 7. Pick up SDK changes

Normal installation uses the pinned npm release and does not include local SDK edits. Contributors can stop Metro and run `npm run setup:local` to test unpublished changes. This temporarily installs local packages without changing registry manifest/lockfile pins. Restart Metro afterward and rebuild the native app if native code changed. Run `npm ci` or `npm run setup` to restore the installed npm release. Generated `ios/`/`android/` folders are ignored. Keep repeatable host settings in `app.config.js`. If native configuration changes, regenerate with:

```sh
npm run prebuild
```

This disposable test host's script uses `--clean --no-install`, recreating its ignored native folders. Do not use clean prebuild indiscriminately in a real app with hand-edited native projects. Then repeat the appropriate native run command. Do not edit node_modules or generated native files as a permanent fix. JavaScript-only SDK edits still require setup:local and a Metro restart.

The Android URI-upload fix is currently local only. It is absent from npm `0.1.0`; no `0.1.1` release has been published. Use `npm run setup:local` and restart Metro to test it. This patch changes SDK JavaScript only; the final verification used local package overrides while the manifests/lockfiles kept their registry pins.

`npm run typecheck` checks the host. Native bridge changes require both native builds, tested one at a time. Published npm `0.1.0` passed fresh iOS pods/build and eleven Simulator UI cases across the initial run and a focused replay rerun. Its Expo Web export/types and eleven scenario groups each in Chromium/WebKit also passed; Firefox could not launch.

Current local SDK packages were then rebuilt for iOS Simulator. Ten UI cases passed in the full run and the replay case passed in a focused rerun, for eleven cases across both runs. A 283,775-byte MP4 reached ready with a recorded hash. The replay case included local preview replacement/clear and sends from two new clients without media after recorder destruction. The final browser pass also completed production export and eleven scenario groups each in Chromium/WebKit using the unchanged npm web package. No physical phones were tested.

The original Android npm run failed when a connection retry read an already-closed file stream. With the local `Expect: 100-continue` fix, clean app/test APK builds and all seven UI groups passed in one run. Both groups passed again in a focused replay/lifecycle rerun, including sends from two new clients without media after recorder destruction. Two MP4s reached ready after deliberate reused-connection disconnects, with one complete binary POST per video and matching hashes. The fix adds no SDK retry loop or dependencies. The final Pixel 10/API 37 emulator used software graphics, Emulator 37.3.10 and Platform-Tools 37.0.3. See [verification](../../sdk/VALIDATION.md) for exact scope.

## 8. Repeat automated checks

Use the installed npm release for these checks. Build the target first, then run its UI/browser checks without another runtime running.

For the test app's player lifecycle regressions, install the development tools in `sdk/web` with `npm ci` first, then run from this Expo folder:

```sh
npm run test:preview
```

This Node test needs no device, Metro or endpoint. Five lifecycle scenarios passed using React StrictMode and a mocked player: remounting, replacement, release order, creation failure and stop failure. It does not verify native video decoding/playback.

For Android UI checks, first build/install this app and start Metro on port 8081 and the local endpoint on 8787. Connect one Android target, stop iOS, and run:

```sh
npm run test:android-ui
```

If several devices are connected, select one with `RELAY_ANDROID_SERIAL=YOUR_DEVICE_ID npm run test:android-ui`. The runner does not start an emulator or build/install the main app. It builds and installs its test APK using temporary Gradle configuration and at most two workers, forwards the local ports, then checks the running app and runtime errors. Keep `JAVA_HOME` and `ANDROID_HOME` set as in the Android setup above.

To repeat only the two replay/lifecycle groups:

```sh
npm run test:android-ui -- --replay
```

This focused run first warms the native upload connection with a PNG. It then uses `upload-disconnect-once` to require a disconnect before `100 Continue`, a complete replacement upload and verified MP4 bytes. Use the local patch while it remains unpublished.

Use the native iOS UI runner only after the current Expo iOS app is built and installed with bundle ID `app.feedbackrelay.test.expo`. Keep its Metro server on port 8081 and the local endpoint on 8787 running. Stop Android and select one installed/booted iOS simulator. From this app folder:

```sh
RELAY_IOS_DESTINATION='platform=iOS Simulator,id=YOUR_SIMULATOR_UUID' npm run test:ios-ui
```

Replace the UUID with one from `xcrun simctl list devices available`. Without the variable, the runner selects a booted iPhone, then an available iPhone 17 Pro or another available iPhone. It uses the device ID so multiple installed iOS runtimes do not confuse selection. The runner creates a temporary native test host, uses two Xcode jobs and ad-hoc signing, launches the installed Expo app and verifies endpoint receipts. It does not build the Expo app or start Metro/the endpoint. The cases cover data/screenshots, errors/cycles, multipart files, URI objects, local restrictions, relay replacement, retry, cancellation and replay lifecycle.

For the production web export and browser flows, stop Metro so port 8081 is free, keep the local endpoint running, and run serially:

```sh
npm run typecheck
npm run build:web
npm run test:web
```

The browser suite serves `dist/` itself on port 8081 and uses the web SDK's installed Playwright tools/browser runtimes. Install those browsers through the web SDK's development commands first. It attempts Chromium, Firefox and WebKit serially by default; select engines with `npm run test:web -- chromium webkit`. An engine that cannot launch is reported as UNAVAILABLE and returns a nonzero result, not a pass. Expo's React page needs JavaScript; this suite tests its normal HTML action and SDK enhancement after rendering, not initial JavaScript-disabled rendering.

The latest Chromium/WebKit runs covered HTML action, enhanced FormData/PNG, JSON, errors/cycles, multipart file bytes, URI-shaped JSON, capture restrictions, validation, retry/upload failure, replay lifecycle and cancellation/destruction, including two-relay sends without media after recorder destruction. Replay cases permit an omission when encoding is unavailable. Firefox was not rerun after earlier attempts timed out at 20 seconds with host renderer/framebuffer errors before SDK assertions ran.

See the [consumer results](../README.md#verification) and [SDK record](../../sdk/VALIDATION.md) for executed checks and browser limitations.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Native module missing | Use an installed development/production native build, not Expo Go; setup and rebuild. |
| Web package missing | Run setup to install the core, replay add-on and web packages from npm. |
| Metro busy/bundle unavailable | Keep one instance/port for this project, or use no-bundler. |
| Player reports a released shared object | After updating the test app's JavaScript, stop Metro, restart it with npm run start, then reopen the app. The host's player lifecycle fix needs no SDK patch. |
| Delivery failed / local endpoint unreachable | Start the fixture on 8787 and check its health page/app URL; Android also needs adb reverse. The separate port-8000 backend uses a different contract. Local collection is not acceptance. |
| Android URI upload reports StreamClosed | npm `0.1.0` lacks the local connection-reuse fix. Use setup:local and restart Metro to test the patch; event acceptance still does not confirm replay completion. |
| Emulator hangs during startup | Update Android Emulator and Platform-Tools in Android Studio's SDK Manager. The verified run used Emulator 37.3.10, Platform-Tools 37.0.3 and one API 37 emulator with software graphics. |
| Slow/blank emulator | Stop other runtimes, use enough guest RAM and automatic graphics. |
| Old behavior | Setup uses the pinned npm release. Use setup:local for unpublished edits, restart Metro and rebuild for native changes. |
