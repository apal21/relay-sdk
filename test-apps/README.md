# Run the Relay test apps

These small apps exercise the SDKs against a separate local endpoint. Their screens/forms belong to the apps; Relay displays no UI. The production backend, AWS and a database are not used. Use synthetic data only.

Use **web** or **Expo** for the JavaScript SDKs. The **native iOS** app uses the public Swift Package Manager release `0.1.1` from GitHub; **native Android** uses Maven Central release `0.1.1`. See the [distribution guide](../sdk/DISTRIBUTION.md) for release status.

This checkout targets unpublished npm `0.1.2`; web/Expo require `npm run setup:local` before running. React Native Web uses the same core/replay imports as native, without a host web adapter or separate web SDK dependency. The recorded npm release results remain for `0.1.1`.

The **Flutter** app uses the published `feedbackrelay` and `feedbackrelay_replay` packages at `0.1.0`. All seven integration groups passed with hosted packages on Android emulator, iOS Simulator and Chrome; see its [guide](flutter/README.md).

| Folder | Target | Guide |
| --- | --- | --- |
| `server/` | In-memory intake and media validation | [Server](server/README.md) |
| `web/` | Browser app, including plain HTML | [Web](web/README.md) |
| `android/` | Native Kotlin | [Android](android/README.md) |
| `ios/` | Native Swift | [iOS](ios/README.md) |
| `expo/` | React Native Android/iOS and Expo Web | [Expo](expo/README.md) |
| `flutter/` | Flutter Android/iOS/web using hosted `0.1.0` packages | [Flutter](flutter/README.md) |

## 1. Prepare only the tools you need

- **Server/web:** Node.js 26 and npm.
- **Android:** Android Studio, JDK 17, Platform 36, Build-Tools 36.0.0 and an API 24+ device/emulator. Replay recording needs API 26+.
- **iOS:** macOS, Xcode with Swift 5.9+ and an installed iOS 15+ simulator runtime. Replay needs an available H.264 encoder.
- **Expo Android:** also Node/npm, NDK 27.1.12297006 and CMake 3.22.1.
- **Expo iOS:** also Node/npm and CocoaPods; this Expo host requires iOS 16.4+. Expo is pinned to 57.0.34 with React Native 0.86.3, React 19.2.3 and New Architecture.
- **Flutter:** this host targets Flutter 3.50.1/Dart 3.14; SDK minimums are Flutter 3.44/Dart 3.12. Use `flutter doctor` for native platform tools. Core needs iOS 15+/API 24+; Android recording needs API 26+.

Standalone browser core API floors are Chrome/Edge 93+, Firefox 92+ and Safari/iOS Safari 15.4+. Replay additionally needs WebCodecs, a working H.264 encoder and HTTPS or localhost: Chrome/Edge 94+, desktop Firefox 130+ or Safari/iOS Safari 16.4+ are API floors. Flutter web also has its Flutter runtime's browser requirements. Firefox Android cannot record replay. These are capability floors, not runtime certification of every browser/device; unavailable video does not prevent ordinary sends.

The platform guides explain installation and running commands. Replace `/path/to/relay-sdk` with your checkout's path, keeping quotes around paths containing spaces. The repository root contains `sdk/` and `test-apps/`.

## 2. Start the local endpoint

This step is needed for delivery tests. Without it, Send can still show locally collected data/media, but delivery fails. Video preview also works offline. In a Terminal at the repository root:

```sh
node test-apps/server/server.mjs
```

Leave it running. Open [http://127.0.0.1:8787/](http://127.0.0.1:8787/) to see its JSON information page. No npm install is needed. Defaults are team `local-team`, key `pk_local_test` and relay `contact`; apps already use them. This fixture on port 8787 implements the SDK contract. The separate backend on port 8000 uses a different contract and is not a replacement for it.

SDK sends post directly to the relay URL. They do not fetch settings. Connect binds a new client to the selected relay; it does not contact the endpoint. Changing destinations replaces the client, cancels old work and clears retry state. An app's Ready status means the client exists, not that the service has accepted data.

## 3. Run one target at a time

Run JavaScript consumers in this order: **web → Expo Android → Expo iOS → Expo Web**. Run native iOS/Android release checks separately. Keep the small endpoint running, but stop the previous app/dev server/emulator before starting the next target. Do not build Gradle and Xcode together. Use at most two build workers where supported.

Run Flutter Android, iOS and web separately too. Run `flutter pub get` in `test-apps/flutter`, then follow its [platform guide](flutter/README.md). Hosted SDK installation needs no source preparation; that guide also explains optional local overrides for contributors.

On Android, forward the test port after booting the emulator:

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
```

Use your actual SDK path. Select `adb -s SERIAL` if several targets are connected. Simulators and desktop browsers reach the localhost address directly; physical phones need separate networking/signing setup.

The web/Expo manifests target `0.1.2`, which is not on npm yet. Use their local setup command rather than `npm ci` or registry setup for this checkout. Native iOS resolves the public GitHub Swift package at exactly `0.1.1`; its committed lockfile pins the release commit. Native Android resolves the core/replay Maven Central artifacts at `0.1.1`.

Stop the app server and run `npm run setup:local` in `test-apps/web` or `test-apps/expo`. It builds and installs local SDK archives without publishing or changing manifest/lockfile versions. Restart the app server afterward; rebuild Expo if native code changed. Native Android contributors can select SDK source with `-PrelaySdkSource=local`; see its guide.

Local `sdk/ios` edits do not affect the pinned native iOS app. Use the SDK's own contributor example for source changes, following the [iOS contributor guide](../sdk/ios/README.md#contributor-development).

## 4. Exercise the shared behavior

Every SDK uses one `send` method. It detects JSON, errors/circular objects and multipart data automatically. Valid JSON stays exact; files stay binary and oversized JSON fails.

In the `0.1.2` web/React Native source, only `teamId`, `relayId` and `publishableKey` are required. Optional `appId` overrides the default iOS bundle ID, Android package name or browser origin.

Follow the [complete checklist](TESTING.md) for ordinary JSON, errors/circular objects, capture restrictions, context, local capture controls, retry, cancellation, independent clients, replay and cleanup. Some extra controls exist only on web/Expo; the checklist distinguishes them from native basic checks.

The apps display the latest five JSON collection records from `onCollected`, with delivery status/receipt separately. Flutter receives a `RelayCollected` object; the other SDKs pass JSON/PNG arguments. React Native supplies a borrowed PNG URI on native platforms or a Blob on web; the host copies the URI or creates its own object URL. The SDK does not create a display URL. The JSON contains normalized data, device/context details and PNG/file descriptors, never binary bytes or SDK URIs. Invalid input or early cancellation can fail before collection.

Pressing Send also displays the latest actual PNG when capture succeeds. It uses the observer's PNG value, without another capture or server echo. When replay replaces PNG, a new Send starts local video preview from the existing history independently of delivery; it does not wait for a receipt. A same-ID retry keeps the original video preview rather than showing newer activity, unless it is cleared or media is prohibited. This local preview and the SDK's separately frozen event attachment can differ slightly; the preview is not proof of the uploaded clip. Media remains visible when delivery fails. Capture prohibition/failure or missing history shows an unavailable/omission state, never a stale successful capture. Keep only the latest local media; the apps own its cleanup. Neither a data view nor a playable image/video proves acceptance.

The app keeps the input needed for retry. A Retry action uses the same client/relay and failed submission ID and collects another local snapshot; a new send gets a new ID. No SDK draft, form, preview UI or automatic retry exists. Replay is off by default. Enable it, choose auto or 1–10 FPS, and Apply/Connect. It retains at most 10 seconds and replaces PNG capture. Replay video uploads after the event receipt. Inspect replay separately from the event receipt: this fixture reports pending, ready or omitted status; ready entries include a video descriptor and hash. Best-effort media requests can leave a pending record or no record if the network/process stops. See the [state checklist](TESTING.md#optional-local-replay) for protocol states and retry behavior. Clear history and Destroy recorder are separate from client destruction. No audio or gestures are recorded.

To test video without sending, enable replay and Apply/Connect, interact for a few seconds, then use Preview recording (Preview video in the browser app). Send also starts a local preview for a new occurrence; the manual control remains separate. The app plays the locally exported clip; no Relay request, receipt or server-returned video is involved. You can stop the endpoint to verify this. Keep the app and its web/Metro server running. Missing history, unsupported encoding or busy resources show an omission instead. Swift/Kotlin/Expo native hosts copy clips before releasing them. Flutter retains the borrowed lease until its player is disposed, with a 45-second host preview limit. Standalone browser hosts keep one object URL. Replacing/clearing playback releases the old media. Sending remains a separate action.

Native battery labels show the percentage from the latest collected `device.batteryLevel`, or Unavailable when the device/simulator supplies none. Web intentionally shows Unavailable and requests no battery API. This is a collected snapshot, not a live battery monitor: send once to collect it, even if delivery then fails. Previewing video alone does not refresh diagnostics.

The replay label shows the applied Auto/Fixed mode and selected rate, such as Auto · 2 FPS. It refreshes about once per second while foregrounded and shows unavailable when recording is inactive. This is the recorder's target, not a measured encoded/delivered frame rate, and is not uploaded. The refresh timer belongs only to the test app.

If Auto remains at 1 FPS, it may be working as intended: an increase requires enough capture-work budget and three qualifying checks. See the [exact platform rules](../sdk/CONTRACT.md#automatic-fps-rules). Simulator/Debug overhead does not establish physical-device performance.

For optional service debugging, open [accepted submissions and request history](http://127.0.0.1:8787/_test/submissions) directly in a browser. The apps do not fetch these records. Restart/reset the endpoint to clear its in-memory records. The fixture is for local testing, not production use.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Delivery failed / connection refused | Start the fixture on port 8787; confirm its health page and app URL. On Android repeat port forwarding after emulator restart. The local preview is not a receipt. |
| Invalid configuration | Check URL, team, relay, key and local options. There is no settings endpoint. |
| Old SDK behavior | Rerun setup:local for web/Expo source changes; rebuild native hosts when needed. Native iOS uses its pinned Swift release. |
| No image | Check client/per-send restrictions, protected windows and replay omission reasons. Capture is best effort. |
| Waiting send | `wait` delays acceptance for 30 seconds; cancel promptly to test cancellation. |
| Expo module unavailable | Use a native build, not Expo Go. |
| Slow build/emulator | Run one target at a time, enough guest RAM and automatic graphics. |

## Verification

The unreleased npm `0.1.2` source passed consumer builds and twelve browser groups each in Chromium/WebKit. Native runtime checks remain deferred; see the [current source record](../sdk/VALIDATION.md#npm-012-source-update). The following npm checks used published `0.1.1`, including its former Expo host web adapter.

All three npm `0.1.1` packages are published, and their registry integrity values match the clean release archives. Expo installed all three with `npm ci`; every installed package file matched the release archive, without source links. Checks ran one target at a time.

Native iOS also passed a fresh GitHub-package installation and all sixteen UI tests in one clean Simulator run. Its lockfile pins the released `0.1.1` commit; local and accepted payloads assert the SDK identity/version.

| Consumer | Verified result |
| --- | --- |
| Browser app | TypeScript/Vite production build passed |
| Native iOS (Swift Package Manager) | Fresh package resolution and app/test build passed. All sixteen UI cases passed on iPhone 17 Pro Simulator, iOS 26.5, including offline PNG/video playback, multipart files, retry and cancellation. A completed MP4 upload was verified |
| Native Android (Maven Central) | Debug/Release builds, Debug lint and dependency checks passed. All seven UI groups passed in one completed Pixel 10/Android 17/API 37 emulator run, including offline MP4 playback and a ready uploaded replay. An independent core-only Release consumer also compiled |
| Expo host | TypeScript and five player lifecycle scenarios passed |
| Expo Web | Production export and eleven scenario groups each in Chromium/WebKit passed; accepted submissions reported SDK version `0.1.1` |
| Expo Android | App/test APK builds and all seven UI groups passed in one clean emulator run. Submitted SDK version `0.1.1` and two ready MP4 uploads were verified, including deliberate connection faults and binary hashes |
| Expo iOS | App build and all eleven scenarios passed on iPhone 17 Pro Simulator, iOS 26.5: nine in the full run and two in a focused rerun. Submitted SDK version `0.1.1` and a ready MP4 were verified |
| Flutter (pub.dev `0.1.0`) | Hosted package resolution and all seven integration groups passed on Pixel 10/Android 17/API 37, iPhone 17 Pro Simulator/iOS 26.5 and Chrome 158, one target at a time. Actual PNG/files, offline MP4 playback and ready replay uploads were verified |

The initial Expo iOS run had two simulator app-launch timeouts before SDK assertions. Restarting the simulator service allowed both focused cases to pass; this was not one clean eleven-case run. Details are in the verification record below.

No physical phones were tested. These checks do not establish performance or every device/lifecycle combination. Firefox was not rerun after its earlier host launch failure.

Release `0.1.1` fixes the Android closed-stream upload failure found in `0.1.0`. The [verification record](../sdk/VALIDATION.md) preserves the earlier release/local-patch results, exact media sizes/hashes and remaining coverage limits.
