# Run the Relay test apps

These small apps exercise the SDKs against a separate local endpoint. Their screens/forms belong to the apps; Relay displays no UI. The production backend, AWS and a database are not used. Use synthetic data only.

Use **web** or **Expo** to test the published npm packages. The native Swift/Kotlin apps are contributor hosts for the native SDK source; their standalone packages are not published yet.

| Folder | Target | Guide |
| --- | --- | --- |
| `server/` | In-memory intake and media validation | [Server](server/README.md) |
| `web/` | Browser app, including plain HTML | [Web](web/README.md) |
| `android/` | Native Kotlin | [Android](android/README.md) |
| `ios/` | Native Swift | [iOS](ios/README.md) |
| `expo/` | React Native Android/iOS and Expo Web | [Expo](expo/README.md) |

## 1. Prepare only the tools you need

- **Server/web:** Node.js 26 and npm.
- **Android:** Android Studio, JDK 17, Platform 36, Build-Tools 36.0.0 and an API 24+ device/emulator. Replay recording needs API 26+.
- **iOS:** macOS, Xcode with Swift 5.9+ and an installed iOS 15+ simulator runtime. Replay needs an available H.264 encoder.
- **Expo Android:** also Node/npm, NDK 27.1.12297006 and CMake 3.22.1.
- **Expo iOS:** also Node/npm and CocoaPods; this Expo host requires iOS 16.4+. Expo is pinned to 57.0.34 with React Native 0.86.3, React 19.2.3 and New Architecture.

Browser core API floors are Chrome/Edge 93+, Firefox 92+ and Safari/iOS Safari 15.4+. Replay additionally needs WebCodecs, a working H.264 encoder and HTTPS or localhost: Chrome/Edge 94+, desktop Firefox 130+ or Safari/iOS Safari 16.4+ are API floors. Firefox Android cannot record replay. These are capability floors, not runtime certification of every browser/device; unavailable video does not prevent ordinary sends.

The platform guides explain installation and running commands. Replace `/path/to/relay-sdk` with your checkout's path, keeping quotes around paths containing spaces. The repository root contains `sdk/` and `test-apps/`.

## 2. Start the local endpoint

This step is needed for delivery tests. Without it, Send can still show locally collected data/media, but delivery fails. Video preview also works offline. In a Terminal at the repository root:

```sh
node test-apps/server/server.mjs
```

Leave it running. Open [http://127.0.0.1:8787/](http://127.0.0.1:8787/) to see its JSON information page. No npm install is needed. Defaults are team `local-team`, key `pk_local_test` and relay `contact`; apps already use them. This fixture on port 8787 implements the SDK contract. The separate backend on port 8000 uses a different contract and is not a replacement for it.

SDK sends post directly to the relay URL. They do not fetch settings. Connect binds a new client to the selected relay; it does not contact the endpoint. Changing destinations replaces the client, cancels old work and clears retry state. An app's Ready status means the client exists, not that the service has accepted data.

## 3. Run one target at a time

For the published npm packages, use **web → Expo Android → Expo iOS → Expo Web**. Native Swift/Kotlin contributor checks can run separately. Keep the small endpoint running, but stop the previous app/dev server/emulator before starting the next target. Do not build Gradle and Xcode together. Use at most two build workers where supported.

On Android, forward the test port after booting the emulator:

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
```

Use your actual SDK path. Select `adb -s SERIAL` if several targets are connected. Simulators and desktop browsers reach the localhost address directly; physical phones need separate networking/signing setup.

In the web or Expo folder, `npm ci` installs the app's locked dependencies, including the published `0.1.0` SDK packages from npm. Expo installs the React Native core, optional replay add-on and web SDK for its `.web` adapter. This tests the released packages, not local SDK edits. `npm run setup` also selects the pinned registry packages. Native Swift/Kotlin consumers link SDK source directly.

Contributors testing unpublished edits can stop the app server and run `npm run setup:local`. It builds and temporarily installs local SDK packages without changing the registry pins in the manifest/lockfile. Restart the app server afterward; rebuild Expo if native code changed. Run `npm ci` or `npm run setup` to restore the installed registry packages. Neither setup command publishes anything.

## 4. Exercise the shared behavior

Every SDK uses one `send` method. It detects JSON, errors/circular objects and multipart data automatically. Valid JSON stays exact; files stay binary and oversized JSON fails.

Follow the [complete checklist](TESTING.md) for ordinary JSON, errors/circular objects, capture restrictions, context, local capture controls, retry, cancellation, independent clients, replay and cleanup. Some extra controls exist only on web/Expo; the checklist distinguishes them from native basic checks.

The apps display the latest five JSON collection records from `onCollected(json, screenshot)`, with delivery status/receipt separately. The JSON contains normalized data, device/context details and PNG/file descriptors, never binary bytes or SDK URIs. Invalid input or early cancellation can fail before collection.

Pressing Send also displays the latest actual PNG when capture succeeds. It uses the callback's separate media argument, without another capture or server echo. When replay replaces PNG, a new Send starts local video preview from the existing history independently of delivery; it does not wait for a receipt. A same-ID retry keeps the original video preview rather than showing newer activity, unless it is cleared or media is prohibited. This local preview and the SDK's separately frozen event attachment can differ slightly; the preview is not proof of the uploaded clip. Media remains visible when delivery fails. Capture prohibition/failure or missing history shows an unavailable/omission state, never a stale successful capture. Keep only the latest local media; the apps own its cleanup. Neither a data view nor a playable image/video proves acceptance.

The app keeps the input needed for retry. A Retry action uses the same client/relay and failed submission ID and collects another local snapshot; a new send gets a new ID. No SDK draft, form, preview UI or automatic retry exists. Replay is off by default. Enable it, choose auto or 1–10 FPS, and Apply/Connect. It retains at most 10 seconds and replaces PNG capture. Replay video uploads after the event receipt. Inspect replay separately from the event receipt: this fixture reports pending, ready or omitted status; ready entries include a video descriptor and hash. Best-effort media requests can leave a pending record or no record if the network/process stops. See the [state checklist](TESTING.md#optional-local-replay) for protocol states and retry behavior. Clear history and Destroy recorder are separate from client destruction. No audio or gestures are recorded.

To test video without sending, enable replay and Apply/Connect, interact for a few seconds, then use Preview recording (Preview video in the browser app). Send also starts a local preview for a new occurrence; the manual control remains separate. The app plays the locally exported clip; no Relay request, receipt or server-returned video is involved. You can stop the endpoint to verify this. Keep the app and its web/Metro server running. Missing history, unsupported encoding or busy resources show an omission instead. Native hosts copy a borrowed clip into their own cache before releasing it; browser hosts keep only one object URL. Replacing/clearing playback removes the old host copy/URL. Sending remains a separate action.

Native battery labels show the percentage from the latest collected `device.batteryLevel`, or Unavailable when the device/simulator supplies none. Web intentionally shows Unavailable and requests no battery API. This is a collected snapshot, not a live battery monitor: send once to collect it, even if delivery then fails. Previewing video alone does not refresh diagnostics.

The replay label shows the applied Auto/Fixed mode and selected rate, such as Auto · 2 FPS. It refreshes about once per second while foregrounded and shows unavailable when recording is inactive. This is the recorder's target, not a measured encoded/delivered frame rate, and is not uploaded. The refresh timer belongs only to the test app.

If Auto remains at 1 FPS, it may be working as intended: an increase requires enough capture-work budget and three qualifying checks. See the [exact platform rules](../sdk/CONTRACT.md#automatic-fps-rules). Simulator/Debug overhead does not establish physical-device performance.

For optional service debugging, open [accepted submissions and request history](http://127.0.0.1:8787/_test/submissions) directly in a browser. The apps do not fetch these records. Restart/reset the endpoint to clear its in-memory records. The fixture is for local testing, not production use.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Delivery failed / connection refused | Start the fixture on port 8787; confirm its health page and app URL. On Android repeat port forwarding after emulator restart. The local preview is not a receipt. |
| Invalid configuration | Check URL, team, relay, key and local options. There is no settings endpoint. |
| Old SDK behavior | Setup installs the pinned npm release. Use setup:local for unpublished SDK edits; rebuild Expo for native changes. |
| No image | Check client/per-send restrictions, protected windows and replay omission reasons. Capture is best effort. |
| Waiting send | `wait` delays acceptance for 30 seconds; cancel promptly to test cancellation. |
| Expo module unavailable | Use a native build, not Expo Go. |
| Slow build/emulator | Run one target at a time, enough guest RAM and automatic graphics. |

## Verification

All three JavaScript SDKs are published as `0.1.0`. Normal web/Expo setup installs those npm releases, and the manifests/lockfiles retain registry pins. Later patch checks used locally packed SDK overrides on Android and iOS; they are separate from the published-package results. Checks run one target at a time.

| Consumer/source | Verified result |
| --- | --- |
| Browser app | Latest TypeScript/Vite build passed. Earlier Chrome 158 checks passed JSON, circular objects, multipart files and local PNG; local data/images stayed visible after delivery failed and replay playback advanced |
| Expo iOS, npm `0.1.0` | Fresh CocoaPods setup and an arm64 Simulator build passed. Eleven UI cases passed across the initial run and a focused replay rerun |
| Expo iOS, current local SDK packages | App build passed. Eleven UI cases passed across a full run and a focused replay rerun; a real MP4 reached ready |
| Expo player unit checks | Five lifecycle scenarios passed with React StrictMode and a mocked player; these do not prove native playback |
| Expo Android, npm `0.1.0` | The original run passed five of seven UI groups, then replay upload failed with `StreamClosed` |
| Expo Android, unreleased local patch | Clean app/test APK builds and all seven UI groups passed in one run. A later focused replay/lifecycle rerun also passed both groups. Two real MP4 attachments reached ready after deliberate reused-connection disconnects |
| Expo Web | Latest production export and 11 scenario groups each in Chromium and WebKit passed using unchanged npm `0.1.0`, including two-relay sends without media after recorder destruction |

The Android failure came from a connection retry reading a file stream that had already closed. The local fix waits for server approval before reading the upload stream (`Expect: 100-continue`); it adds no SDK retry loop, dependency or native-code change. **It is not in npm `0.1.0`, and `0.1.1` has not been published.** Contributors can test it with `npm run setup:local` in Expo, then restart Metro. Normal installation restores the published release.

The local patch passed 82 React Native core tests, 23 replay-addon tests and 64 endpoint HTTP cases. The Android run verified MP4 files of 115,649 and 172,102 bytes, each with exactly one disconnect before `100 Continue`, one complete binary upload and the expected hash. PNG capture also worked after replay was switched off. The focused rerun also confirmed two new clients can send without media after recorder destruction. The final run used one Pixel 10/API 37 emulator with software graphics, Emulator 37.3.10 and Platform-Tools 37.0.3; updating the tools resolved the earlier startup failures. Host TypeScript and the five player lifecycle scenarios passed again.

Current local packages were also checked on iOS Simulator: ten UI cases passed in the full run and the replay case passed in a focused rerun. A 283,775-byte MP4 reached ready with its SHA-256 recorded. The replay case checked preview replacement/clear and accepted sends from two new clients without media after recorder destruction. A separate focused native Swift check confirmed that retry cannot add media to an occurrence that originally prohibited capture.

The latest browser checks also passed 243 web SDK unit tests. Expo Web groups covered HTML action, enhanced FormData/PNG, JSON, errors/cycles, multipart file bytes, URI-shaped JSON, capture restrictions, validation, retry/upload failure, replay lifecycle and cancellation/destruction. Replay checks allow a documented omission when an encoder is unavailable. Firefox was not rerun after earlier launch attempts timed out with host renderer/framebuffer errors; no Firefox SDK pass is claimed.

These results do not establish performance, full lifecycle coverage or physical-device behavior. The final web runs used the unchanged published web package; Android/iOS patch runs used current local packages. No physical phones were tested. See [sdk/VALIDATION.md](../sdk/VALIDATION.md) for exact checks. Earlier native iOS offline PNG/video checks also remain recorded there.
