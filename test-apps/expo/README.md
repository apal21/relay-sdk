# Expo Relay test app

One app tests the packed React Native SDK on Android/iOS and its web adapter in Expo Web. The host owns all form/status controls. No production backend, AWS account, EAS service or Expo account is needed. Expo Go is unsupported for native targets because Relay includes native code. Use synthetic data only.

## 1. Prepare

The app pins Expo 57.0.34, React Native 0.86.3 and React 19.2.3 with New Architecture. Use Node.js 26/npm.

- **Android:** an API 24+ target (API 26+ for replay recording), Android Studio/JDK 17, Platform 36, Build-Tools 36.0.0, NDK 27.1.12297006, CMake 3.22.1 and one emulator. Android Studio's SDK Manager installs these versions.
- **iOS:** macOS/Xcode, an installed iOS 16.4+ simulator and CocoaPods.
- **Web:** a desktop browser; native tools are not needed. Use the [browser API floors](../README.md#1-prepare-only-the-tools-you-need); replay additionally requires a working H.264 encoder. The pinned Expo host can have higher requirements than the standalone SDK.

Start the [local endpoint](../server/README.md) in a separate Terminal. Stop other runtimes/builds before running this app. Replace checkout paths with your own.

## 2. Install packages

```sh
cd "/path/to/relay-sdk/test-apps/expo"
npm run setup
```

Setup sequentially packs the core React Native SDK, optional native replay add-on and web SDK, then installs all three local archives. The web dependency is required by this host's `relay.web.ts` adapter. No registry publication occurs. Do not install a standalone Swift/Kotlin SDK separately.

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
5. Test client-wide capture on Apply, per-send screenshot prohibition, context Replace/Clear, Destroy and Read server submissions.

Enable Record local replay, choose auto or fixed 1–10 FPS, then Apply connection. Move or scroll before Send. The optional recorder is shared by the two-relay control, keeps at most 10 seconds and replaces PNG capture. Clear replay history and Destroy replay recorder are separate controls. Video uploads after event acceptance. Inspect replay separately from the event receipt. The fixture reports pending/ready/omitted states; failed best-effort requests can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Use replay-upload-fail/replay-complete-fail for background failure. Native uses @feedbackrelay/react-native-replay; Expo Web uses @feedbackrelay/web/replay. The separate HTML action never records replay.

Follow [TESTING.md](../TESTING.md) for expected behavior and limits. Options are local and sends do not fetch settings. There is no refresh, shake integration, SDK modal or dynamic form renderer. Web capture can use `data-relay-private`; native images have no automatic redaction.

## 7. Pick up SDK changes

Stop Metro, run setup again, then rebuild the native app for native edits. Generated `ios/`/`android/` folders are ignored. Keep repeatable host settings in `app.config.js`. If native configuration changes, regenerate with:

```sh
npm run prebuild
```

This disposable test host's script uses `--clean --no-install`, recreating its ignored native folders. Do not use clean prebuild indiscriminately in a real app with hand-edited native projects. Then repeat the appropriate native run command. Do not edit node_modules or generated native files as a permanent fix. JavaScript-only SDK edits still require repacking/restarting Metro.

`npm run typecheck` checks the host. Native bridge changes require both native builds, tested one at a time. The current revision has compilation/package checks only; no current emulator, Simulator app, browser or UI tests were executed. See [verification](../../sdk/VALIDATION.md) for exact versions and historical runtime checks.

## 8. Repeat automated checks

These runtime checks are deferred for the current revision; the commands describe a future verification pass.

Use the native iOS UI runner only after the current Expo iOS app is built and installed with bundle ID `app.feedbackrelay.test.expo`. Keep its Metro server on port 8081 and the local endpoint on 8787 running. Stop Android and select one installed/booted iOS simulator. From this app folder:

```sh
RELAY_IOS_DESTINATION='platform=iOS Simulator,id=YOUR_SIMULATOR_UUID' npm run test:ios-ui
```

Replace the UUID with one from `xcrun simctl list devices available`. The default destination is iPhone 17 Pro if you omit the variable. The runner creates a temporary native test host, uses two Xcode jobs and ad-hoc signing, launches the installed Expo app and verifies endpoint receipts. It does not build the Expo app or start Metro/the endpoint. The cases cover data/screenshots, errors/cycles, multipart files, URI objects, local restrictions, relay replacement, retry, cancellation and replay lifecycle.

For the production web export and browser flows, stop Metro so port 8081 is free, keep the local endpoint running, and run serially:

```sh
npm run typecheck
npm run build:web
npm run test:web
```

The browser suite serves `dist/` itself on port 8081 and uses the web SDK's installed Playwright tools/browser runtimes. Install those browsers through the web SDK's development commands first. It attempts Chromium, Firefox and WebKit serially by default; select engines with `npm run test:web -- chromium webkit`. An engine that cannot launch is reported as UNAVAILABLE and returns a nonzero result, not a pass. Expo's React page needs JavaScript; this suite tests its normal HTML action and SDK enhancement after rendering, not initial JavaScript-disabled rendering.

See the [consumer results](../README.md#verification) and [SDK record](../../sdk/VALIDATION.md) for executed checks and browser limitations.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Native module missing | Use an installed development/production native build, not Expo Go; setup and rebuild. |
| Web package missing | Run setup; the core, replay add-on and web archives are required. |
| Metro busy/bundle unavailable | Keep one instance/port for this project, or use no-bundler. |
| Local endpoint unreachable | Start it; Android also needs adb reverse. |
| Slow/blank emulator | Stop other runtimes, use enough guest RAM and automatic graphics. |
| Old behavior | Repack, restart Metro and rebuild after native changes. |
