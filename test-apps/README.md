# Run the Relay test apps

These small apps exercise the SDKs against a separate local endpoint. Their screens/forms belong to the apps; Relay displays no UI. The production backend, AWS and a database are not used. Use synthetic data only.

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

In a Terminal at the repository root:

```sh
node test-apps/server/server.mjs
```

Leave it running. Open [http://127.0.0.1:8787/](http://127.0.0.1:8787/) to see its JSON information page. No npm install is needed. Defaults are team `local-team`, key `pk_local_test` and relay `contact`; apps already use them.

SDK sends post directly to the relay URL. They do not fetch settings. Connect binds a new client to the selected relay; it does not contact the endpoint. Changing destinations replaces the client, cancels old work and clears retry state. An app's Ready status means the client exists, not that the service has accepted data.

## 3. Run one target at a time

Use **web → native Android → native iOS → Expo Android → Expo iOS → Expo Web**. Keep the small endpoint running, but stop the previous app/dev server/emulator before starting the next target. Do not build Gradle and Xcode together. Use at most two build workers where supported.

On Android, forward the test port after booting the emulator:

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
```

Use your actual SDK path. Select `adb -s SERIAL` if several targets are connected. Simulators and desktop browsers reach the localhost address directly; physical phones need separate networking/signing setup.

Web/Expo `npm run setup` packs the current SDK archives and installs them locally; it does not publish. Expo setup also packs the optional native replay add-on and matching web SDK for its `.web` adapter. Native Swift/Kotlin consumers link SDK source directly. Repack web/Expo after SDK edits; rebuild native apps for native changes.

## 4. Exercise the shared behavior

Every SDK uses one `send` method. It detects JSON, errors/circular objects and multipart data automatically. Valid JSON stays exact; files stay binary and oversized JSON fails.

Follow the [complete checklist](TESTING.md) for ordinary JSON, errors/circular objects, capture restrictions, context, local capture controls, retry, cancellation, independent clients, replay and cleanup. Some extra controls exist only on web/Expo; the checklist distinguishes them from native basic checks.

The app keeps the input needed for retry. A Retry action uses the same client/relay and failed submission ID; a new send gets a new ID. No SDK draft, form, upload preview or automatic retry exists. Replay is off by default. Enable it, choose auto or 1–10 FPS, and Apply/Connect. It retains at most 10 seconds and replaces PNG capture. Replay video uploads after the event receipt. Inspect replay separately from the event receipt: this fixture reports pending, ready or omitted status; ready entries include a video descriptor and hash. Best-effort media requests can leave a pending record or no record if the network/process stops. See the [state checklist](TESTING.md#optional-local-replay) for protocol states and retry behavior. Clear history and Destroy recorder are separate from client destruction. No audio or gestures are recorded.

Inspect [accepted submissions and request history](http://127.0.0.1:8787/_test/submissions). Restart/reset the endpoint to clear its in-memory records. The fixture is for local testing, not production use.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Connection refused | Start the server; on Android repeat port forwarding after emulator restart. |
| Invalid configuration | Check URL, team, relay, key and local options. There is no settings endpoint. |
| Old SDK behavior | Repack/reinstall web or Expo; rebuild for native edits. |
| No image | Check client/per-send restrictions, protected windows and replay omission reasons. Capture is best effort. |
| Waiting send | `wait` delays acceptance for 30 seconds; cancel promptly to test cancellation. |
| Expo module unavailable | Use a native build, not Expo Go. |
| Slow build/emulator | Run one target at a time, enough guest RAM and automatic graphics. |

## Verification

The current local-options/replay revision has compilation, package and syntax checks only. No current unit, browser, simulator/emulator or UI tests were executed. See [sdk/VALIDATION.md](../sdk/VALIDATION.md) for the exact checks and limitations.

The matrix below is historical: it predates the local-options/replay changes and does not verify their runtime behavior. Those native runs used simulators/emulators, not physical phones:

| Target | Result |
| --- | --- |
| Local endpoint | 42 HTTP cases passed |
| Browser app | Production build and 16 integration cases each in Chromium/WebKit passed, including no-JavaScript file forms |
| Native Swift | 9 iOS Simulator UI integration cases passed |
| Native Android | Build/install and live multipart/file/PNG, retry-context and relay-replacement checks passed |
| Expo Android | Emulator build and 21 live scenarios completed; one screenshot required explicit retry |
| Expo iOS | Archive installed/built outside this repository; 10 simulator UI cases passed; temporary image files cleaned |
| Expo Web | Production export/types passed; 10 Chromium and 10 WebKit scenario groups passed |

Historical Expo Web groups covered HTML action, enhanced FormData/PNG, typed values, errors/cycles, capture restrictions, invalid settings/data, same-ID retry, upload-failure recovery and cancellation/destruction. Their settings-GET cases belong to the older protocol; current sends do not fetch settings. Firefox could not start its renderer on this Mac because of the host sandbox/framebuffer environment; no Firefox SDK result is claimed. All native/browser checks ran sequentially.
