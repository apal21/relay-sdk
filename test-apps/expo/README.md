# Expo Relay test app

One app tests the React Native SDK on Android, iOS and Expo Web. It uses the same core/replay imports on every platform, without a host web adapter. The host owns all form/status controls. No production backend, AWS account, EAS service or Expo account is needed. Expo Go is unsupported for native targets because Relay includes native code. Use synthetic data only.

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

The app targets npm `0.1.4`. `npm ci` installs its locked dependencies; `npm run setup` downloads the SDK versions selected in its manifest. Neither includes local SDK edits. Rebuild native apps after upgrading to pick up the Android upload fix.

For your own app, use `npm install @feedbackrelay/react-native @feedbackrelay/react-native-replay`. The current integration needs no separate `@feedbackrelay/web` dependency or standalone Swift/Kotlin installation. Only `teamId`, `relayId` and `publishableKey` are required. Optional `appId` overrides the inferred iOS bundle ID, Android package name or browser origin.

## 3. Android

Start one emulator; stop iOS. In this app folder:

```sh
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
npm run android
```

Use your actual tool paths. Expo generates/builds/installs the native app and starts Metro, its JavaScript server on port 8081. Repeat forwarding after emulator restart. If Metro for this project is already running on the default port 8081, use `npm run android -- --no-bundler` instead of starting another instance.

## 4. iOS

Stop Android. From the app folder:

```sh
xcrun simctl list devices available
npm run ios -- --device 'YOUR-INSTALLED-SIMULATOR-NAME'
```

Replace the name with one from the list, or use its UUID. Expo generates the project, installs pods, builds, installs and launches. If iOS asks to open Relay Expo Test, choose **Open**. Add `--no-bundler` if reusing this project's Metro instance on the default port 8081. Wait for the app's Ready status; it confirms a client exists, not that the server accepted data.

Physical devices need their own signing/debugging and network configuration. Their localhost is not your computer's. Native screenshots are not automatically masked.

## 5. Expo Web

Stop mobile runtimes and native Metro first. From this folder:

```sh
npm run web
```

Open the local address shown by Expo, normally [http://localhost:8081](http://localhost:8081). The React Native packages select their browser implementation automatically; no WebView, host adapter or native module is loaded. Web diagnostics/capture differ from native. The endpoint allows this local web origin.

Expo Web also shows a real HTML POST action and an optional SDK enhancement for the same app-owned form. Try both: the normal action navigates to JSON, while enhancement sends real multipart FormData and stays in the app, displaying its receipt only. Use the shared controls below for local data/media previews. Repeated tags and files remain multipart; reserved `_relay_` fields are stripped before the SDK send. Expo itself needs JavaScript to render its React page. Use the separate browser app's static HTML form to test an initial page with JavaScript disabled.

## 6. Exercise the controls

1. Keep the default local URL and relay `contact`. Leave App ID override blank to infer the app identity; Apply connection after editing. It binds a new client to the selected relay, cancels old work and clears retry state.
2. Fill the app's own form and Send form data. The same `send` automatically normalizes errors/circular/special objects and preserves exact JSON.
3. Send multipart text/files, then check that oversized JSON, unreadable files and reserved fields fail. Use two independent clients for the two-relay control and test the per-client four-send limit, then Cancel waiting work.
4. Test `fail-once`, `wait` and, with replay off, `upload-fail`. Retry same submission retains original input/ID; fresh sends get new IDs.
5. Test client-wide capture on Apply, per-send screenshot prohibition, context Replace/Clear and Destroy. Inspect the local collected records and their separate delivery status/receipt.

Enable Record local replay, choose auto or fixed 1–10 FPS, then Apply connection. Move or scroll before Send. The optional recorder is shared by the two-relay control, keeps at most 10 seconds and replaces PNG capture. Clear replay history and Destroy replay recorder are separate controls. Video uploads after event acceptance. Inspect replay separately from the event receipt. The fixture reports pending/ready/omitted states; failed best-effort requests can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Use replay-upload-fail/replay-complete-fail for background failure. Both native and web use `@feedbackrelay/react-native-replay`. The separate HTML action never records replay.

The Auto/Fixed · N FPS readout refreshes about once per foreground second and shows unavailable when recording is inactive. It reports the selected capture target, not measured encoded/delivered FPS, and is not uploaded.

Use Preview recording after a few seconds of activity to play a local clip without Send; a new replay Send also starts this local preview automatically. It works without the Relay endpoint: no event, receipt or media download is involved. Missing history/unsupported encoding/busy resources show an omission. The recorder returns a borrowed `uri` on native or `video: Blob` on web, plus `release()`. The host copies the native file or creates its own browser object URL, releases the SDK preview and removes its old media when replaced/cleared. Native battery displays the latest collected percentage or Unavailable; Expo Web always shows Unavailable. The player dependency belongs only to this test app, not the SDK.

The shared controls keep the latest five collected JSON records and display actual PNG/video separately. Native Send copies the observer's borrowed PNG URI synchronously with File.copySync into a host-owned file before returning; on web, `onCollected` supplies a Blob and the host creates/revokes its image URL. The SDK does not create an object URL. A new replay Send starts local video preparation from existing history independently of delivery; retries keep the original video preview. Shared controls, including independent clients/retries, use the observer; the separate enhanced HTML form displays only its receipt. No extra capture or server echo is needed. JSON stays binary/URI-free; local media survives delivery failure. Missing/prohibited capture shows unavailable. Plain HTML has no observer or local media.

For optional remote debugging, open [accepted records](http://127.0.0.1:8787/_test/submissions) manually. The app does not fetch them. Follow [TESTING.md](../TESTING.md) for expected behavior and limits. Options are local and sends do not fetch settings. There is no refresh, shake integration, SDK modal or dynamic form renderer. Web capture can use `data-relay-private`; native images have no automatic redaction.

## 7. Pick up SDK changes

Normal installation uses npm packages and does not include local SDK edits. Contributors can stop Metro and run `npm run setup:local` after SDK edits. It installs local archives without changing manifest/lockfile versions. Restart Metro afterward and rebuild the native app if native code changed. Run `npm ci` or `npm run setup` to restore installed npm packages. Generated `ios/`/`android/` folders are ignored. Keep repeatable host settings in `app.config.js`. If native configuration changes, regenerate with:

```sh
npm run prebuild
```

This disposable test host's script uses `--clean --no-install`, recreating its ignored native folders. Do not use clean prebuild indiscriminately in a real app with hand-edited native projects. Then repeat the appropriate native run command. Do not edit node_modules or generated native files as a permanent fix. JavaScript-only SDK edits still require setup:local and a Metro restart.

Registry-installed npm `0.1.3` passed the five player-lifecycle regressions, production Web export and all twelve browser scenario groups in each of Chromium and WebKit.

With that `0.1.3` release, Android passed all seven UI groups in one clean Pixel 10/Android 17/API 37 emulator run: thirteen submissions, seven PNGs, two ready MP4s and recovery from three intentional connection drops. iOS passed all eleven cases in one clean iPhone 18 Pro/iOS 27 Simulator run: fourteen submissions, eight PNGs and one ready MP4. These are earlier runtime results, not a new `0.1.4` pass.

These video checks confirm preview preparation and accepted uploads, not playback-clock advancement. Targets ran one at a time. No physical phones, performance or broad OS-lifecycle checks were run; Firefox remains unverified. The [verification record](../../sdk/VALIDATION.md) preserves media evidence and earlier releases separately.

## 8. Repeat automated checks

Use registry-installed packages for release checks, or `setup:local` for local SDK changes, and record which was used. Build the target first, then run its UI/browser checks without another runtime running.

The runners check payload versions against the installed SDK manifests, so published packages and local archives use the same checks. Rebuild the app or web export after changing installed packages.

For the test app's player lifecycle regressions, install the development tools in `sdk/web` with `npm ci` first, then run from this Expo folder:

```sh
npm run test:preview
```

This Node test needs no device, Metro or endpoint. Five lifecycle scenarios passed using React StrictMode and a mocked player: remounting, replacement, release order, creation failure and stop failure. It does not verify native video decoding/playback.

The Android transport checks cover the fix published in `0.1.4`, which removes the `Expect` handshake. Install the selected npm packages, restart Metro and rebuild the Android app. Use `setup:local` only when testing source edits. The registry `0.1.3` results above remain historical results for that package.

For Android UI checks, first build/install this app and start Metro on port 8081 and the local endpoint on 8787. Connect one Android target, stop iOS, and run:

```sh
npm run test:android-ui
```

If several devices are connected, select one with `RELAY_ANDROID_SERIAL=YOUR_DEVICE_ID npm run test:android-ui`. The runner does not start an emulator or build/install the main app. It builds and installs its test APK using temporary Gradle configuration and at most two workers, forwards the local ports, then checks the running app and runtime errors. Keep `JAVA_HOME` and `ANDROID_HOME` set as in the Android setup above.

To repeat only the two replay/lifecycle groups:

```sh
npm run test:android-ui -- --replay
```

This focused run first warms the native upload connection with a PNG. It then uses `upload-disconnect-once` to require a disconnect before body consumption, a complete replacement upload and verified MP4 bytes without an `Expect` header.

For three additional transport groups, restart the separate fixture from the repository root with a second storage port:

```sh
RELAY_TEST_STORAGE_PORT=8788 node test-apps/server/server.mjs
```

Then, from this Expo folder, run:

```sh
npm run test:android-ui -- --transport
```

The runner resets synthetic fixture state and forwards API port 8787, storage port 8788 and Metro port 8081. It checks PNG and repeated native file-URI multipart uploads through a server that never sends `100 Continue`, drops before/after media bodies, explicit same-ID retry/cancellation, repeated MP4 delivery and main-receipt isolation from video-upload failure. It verifies received byte hashes, storage credential isolation, SDK temporary-file cleanup and preservation of caller-owned files. All three groups passed on Pixel 10/API 37 on 7 December 2026 using packed candidate SDKs. The existing seven Android groups and eleven iOS Simulator cases also passed, one platform at a time. Those checks used local archives before publication; they are not registry-consumer results for `0.1.4`. Video checks permit explicit omission when the device has no usable encoder; the Android run produced actual MP4s. See the [verification record](../../sdk/VALIDATION.md) for limits and evidence.

Use the native iOS UI runner only after the current Expo iOS app is built and installed with bundle ID `app.feedbackrelay.test.expo`. Keep its Metro server on port 8081 and the local endpoint on 8787 running. Stop Android and select one installed/booted iOS simulator. From this app folder:

```sh
RELAY_IOS_DESTINATION='platform=iOS Simulator,id=YOUR_SIMULATOR_UUID' npm run test:ios-ui
```

Replace the UUID with one from `xcrun simctl list devices available`. Without the variable, the runner selects a booted iPhone, then an available iPhone 17 Pro or another available iPhone. It uses the device ID so multiple installed iOS runtimes do not confuse selection. The runner creates a temporary native test host, uses two Xcode jobs and ad-hoc signing, launches the installed Expo app and verifies endpoint receipts. That temporary host copies the native iOS project's pinned Swift package and lockfile; first-time resolution needs GitHub access. The Expo app itself uses its npm packages. The runner does not build the Expo app or start Metro/the endpoint. The cases cover data/screenshots, errors/cycles, multipart files, URI objects, local restrictions, relay replacement, retry, cancellation and replay lifecycle.

For the production web export and browser flows, stop Metro so port 8081 is free, keep the local endpoint running, and run serially:

```sh
npm run typecheck
npm run build:web
npm run test:web
```

The browser suite serves `dist/` itself on port 8081 and uses the web SDK's installed Playwright tools/browser runtimes. Install those browsers through the web SDK's development commands first. It attempts Chromium, Firefox and WebKit serially by default; select engines with `npm run test:web -- chromium webkit`. An engine that cannot launch is reported as UNAVAILABLE and returns a nonzero result, not a pass. Expo's React page needs JavaScript; this suite tests its normal HTML action and SDK enhancement after rendering, not initial JavaScript-disabled rendering.

The npm `0.1.3` Chromium/WebKit runs passed all twelve scenario groups per engine. Replay cases permit an omission when encoding is unavailable, so a passed suite does not guarantee video support in every browser. Playback-clock advancement was not asserted; Firefox remains unverified.

See the [consumer results](../README.md#verification) and [SDK record](../../sdk/VALIDATION.md) for executed checks and browser limitations.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Native module missing | Use an installed development/production native build, not Expo Go; setup and rebuild. |
| Built-in web support missing | Check that the selected npm `0.1.4` packages are installed, then restart Metro. The integration needs only the React Native core/replay packages. |
| Metro busy/bundle unavailable | Keep one instance/port for this project, or use no-bundler. |
| Player reports a released shared object | After updating the test app's JavaScript, stop Metro, restart it with npm run start, then reopen the app. The host's player lifecycle fix needs no SDK patch. |
| Delivery failed / local endpoint unreachable | Start the fixture on 8787 and check its health page/app URL; Android also needs adb reverse. The separate port-8000 backend uses a different contract. Local collection is not acceptance. |
| Android URI upload reports StreamClosed | Check the installed version. npm `0.1.0` lacks the fix included in `0.1.1`. Event acceptance does not confirm replay completion. |
| Emulator hangs during startup | Update Android Emulator and Platform-Tools in Android Studio's SDK Manager. The verified run used Emulator 37.3.10, Platform-Tools 37.0.3 and one API 37 emulator with software graphics. |
| Slow/blank emulator | Stop other runtimes, use enough guest RAM and automatic graphics. |
| Old behavior | Check the installed npm version. For local SDK edits, rerun setup:local, restart Metro and rebuild for native changes. |
