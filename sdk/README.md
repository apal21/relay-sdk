# Relay SDKs

These SDKs send data directly to a compatible Relay API. They add no screens or form fields. Build your UI in your app and call the SDK when the user submits, or call it from an existing error handler.

## Choose a platform

| Platform | Core minimum | Optional replay | Guide |
| --- | --- | --- | --- |
| Swift | iOS 15+, Swift 5.9+ | iOS 15+ and an available H.264 encoder | [iOS](ios/README.md) |
| Kotlin | Android API 24+ (Android 7) | Recording requires API 26+ (Android 8); the module still installs on API 24–25 | [Android](android/README.md) |
| React Native | RN 0.86.3, New Architecture; iOS 15.1+/Android API 24+ or a supported browser | Android recording requires API 26+; browser replay needs WebCodecs/H.264 | [React Native](react-native/README.md) |
| Flutter | Flutter 3.44+/Dart 3.12+; iOS 15+/Android API 24+ or Flutter-supported web browser | Android recording requires API 26+; web needs a secure context and WebCodecs/H.264 | [Flutter](flutter/README.md) |
| Web SDK | Chrome/Edge 93+, Firefox 92+, Safari/iOS Safari 15.4+ | Chrome/Edge 94+, desktop Firefox 130+, Safari/iOS Safari 16.4+; H.264 capability check required | [Web](web/README.md) |
| Plain HTML | Browser form POST support; no JavaScript package | No SDK capture, diagnostics or replay | [HTML](web/README.md#plain-html-without-javascript) |

These are declared source/API baselines, not certification that every listed version/device has passed runtime tests. Browser imports and factory construction, including React Native's default entry, are safe during server rendering; browser sending/recording requires a browser document. RN uses the same imports on iOS, Android and web. Its browser/default entry selects the canonical web implementation without installing React Native in a browser-only host; native hosts still need the supported React/RN versions below. Native bindings remain iOS/Android only; React Native Windows/macOS are unsupported. Browser core floors follow [Object.hasOwn support](https://github.com/mdn/browser-compat-data/blob/main/javascript/builtins/Object.json); replay also needs HTTPS/localhost and a working encoder. Firefox Android replay is unsupported. Older core browsers and React Native's Legacy Architecture/Expo Go are unsupported. A supported core can still deliver events when replay is unavailable; video is omitted without PNG fallback.

RN packages declare `>=0.86.3 <0.87` and React `^19.2.3`. A host may require newer OS versions: the Expo 57.0.34 host used for builds requires iOS 16.4. Flutter's own OS/browser support also applies; its desktop targets are unsupported by Relay. Native builds use Xcode or JDK 17/Android SDK 36; this checkout's JavaScript build tools use Node.js 26/npm. Build-tool versions are separate from the device minimums above.

Native SDKs use system frameworks; RN and Flutter reuse the Swift/Kotlin collectors. Browser capture loads its DOM renderer only when needed; Flutter web captures an explicitly selected Flutter subtree. Each guide covers installation, JSON/errors/files, retries, cancellation and checks. The npm packages are published at `0.1.3`, with automatic app identity and same-import RN web support. Normal installs use npm; source archives are for contributor changes. Native iOS remains Swift Package Manager `0.1.1` from [relay-sdk-swift](https://github.com/apal21/relay-sdk-swift). Native Android remains Maven Central `0.1.1`: `app.feedbackrelay:relay-sdk` and optional `app.feedbackrelay:relay-replay`. Flutter core `0.1.1` is published on pub.dev as [`feedbackrelay`](https://pub.dev/packages/feedbackrelay); optional [`feedbackrelay_replay`](https://pub.dev/packages/feedbackrelay_replay) remains `0.1.0`. Maintainers can follow the [distribution guide](DISTRIBUTION.md). The SDKs are licensed under the [Apache License 2.0](../LICENSE). Third-party components retain their own licenses.

This checkout prepares npm `0.1.4`; it is not published yet. Its React Native Android multipart fix requires matching core/replay packages and a native rebuild. Normal npm installation still resolves the published `0.1.3` packages. Contributor archive instructions use the source version.

## One send method

| Input | Handling |
| --- | --- |
| JSON with finite numbers | Preserved exactly; limits fail instead of truncating data |
| Error, circular object or custom native object | Automatic size-limited diagnostic summary with cycle references, special-value markers and common credential-key redaction |
| FormData / native RelayFormData | Original text parts, repeated fields and binary files sent as multipart |
| Browser File/Blob or Flutter RelayFile | A multipart file field named `file` |

Call `send` directly; no mode flag or conversion step is needed. Do not stringify errors: their cause/stack may be lost. Oversized/deep valid JSON is rejected; it never silently becomes truncated diagnostics. Context remains strict JSON.

Diagnostic conversion is intentionally incomplete and cannot detect every secret or safely inspect every custom implementation. Exact JSON, form fields/files and context are not redacted. Use multipart data to attach files; placing a binary value inside an arbitrary object does not upload its contents.

Each client has one required, immutable relay ID and allows up to four active sends. Use separate clients for separate destinations; each owns its context and resources. All SDK options are local. There is no settings request, polling or refresh method.

## Configure a client

Supply `teamId`, `relayId` and `publishableKey` at initialization. `send(data, options)` uses that fixed relay; changing destinations requires a new client. App identity defaults to the iOS bundle ID, Android package ID or browser origin. The browser origin includes scheme, host and port, without path/query/fragment; unavailable or opaque origins use `unknown`. Set `appId` only when you need an override. `baseUrl` defaults to `https://api.feedbackrelay.app`. That address is a default, not a claim that a production service or account is available.

A compatible service must implement the [version-2 JSON and multipart contract](CONTRACT.md). Get the team/relay/key from that service. A publishable key identifies where submissions go; it does not prove they came from your app.

Screenshots are allowed by default. Set the client screenshot option to false to prohibit capture; a per-send true value cannot override that restriction. An optional replay provider replaces PNG capture, including when video is unavailable. Your app chooses capture locally; the service does not configure the SDK.

Local `uploadLimits` defaults to 10 files, 3 MiB (3,145,728 bytes) per file and 3 MiB combined. Its fields are `maxFiles`, `maxFileBytes` and `maxTotalFileBytes`. JavaScript overrides supply all three; native helper constructors use defaults for omitted fields. Any zero disables files, including empty files. The SDK checks these limits before reading file contents, capture or upload. The service independently checks actual received bytes and can reject a request that exceeds its own policy or transport limit.

## Parameters and why they exist

Swift uses `ID`/`URL` spellings, such as `teamID` and `baseURL`. Other SDKs use `teamId` and `baseUrl`. Flutter uses named send arguments rather than an `options` object.

| Initialization parameter | Required/default | Purpose and necessity |
| --- | --- | --- |
| `teamId` | Required everywhere | Team scope in the current API route. Removing it would require changing backend routing. |
| `relayId` | Required everywhere | The destination for this client. Create another client for another relay. |
| `publishableKey` | Required everywhere | A revocable submission credential. It is public and does not prove app authenticity. |
| `appId` | Optional override | Stable source-app metadata, not authorization. Defaults to native bundle/package identity or browser origin. |
| `baseUrl` | Default: `https://api.feedbackrelay.app` | Optional override for local testing and compatible deployments. |
| `appVersion`, `appBuild` | Optional | Release metadata for diagnosing regressions. Native collectors, including RN, read host defaults; web supplies them explicitly. |
| `context` | Default: empty object | Optional explicit values reused by later sends, such as user ID or screen name. |
| `screenshot` / native `screenshotEnabled` | Default: true | Allow PNG capture, or video when a replay provider is supplied. False is a client-wide privacy ceiling. |
| `uploadLimits` | Default: 10 files / 3 MiB each / 3 MiB combined | Local count/per-file/combined checks before file reads. The service still enforces its own limits. |
| `replay` | Optional; no recorder by default | A provider from the separate replay module. Replaces PNG capture without adding replay code to the core SDK. |
| `privateSelectors` | Browser capture; default: empty array | Additional CSS selectors to hide in PNGs/replay frames without changing the live page. Password/private/iframe exclusions already apply. Native capture does not use DOM selectors. |
| `captureSource` | Flutter web only for capture | An explicit painted Flutter subtree, attached with the nonvisual RelayCaptureBoundary. Ordinary sends work without it; DOM selectors do not mask canvas content. |
| `requestTimeout` | Swift only; default: 30 seconds | Optional limit for network requests. |
| `connectTimeoutMillis`, `readTimeoutMillis` | Kotlin only; defaults: 15,000 / 30,000 | Optional connection/read limits. Keep the defaults unless the host needs different limits. |

Sending normally needs `data` and, on Kotlin, a result callback. The remaining controls are optional:

| Send parameter | Purpose |
| --- | --- |
| `data` | The JSON value, string, error/object or multipart data to deliver. |
| `options.submissionId` | Reuse the failed occurrence's ID for a deliberate retry. New sends generate it automatically. Swift spells this `submissionID`. |
| `options.context` | Replace stored context for this send only. Omit it to use the stored context. |
| `options.screenshot` / native `screenshotEnabled` | Prohibit capture for this send without changing future sends. Omit it to inherit existing restrictions. |
| `options.signal` | Web/RN cancellation through AbortSignal. Swift uses Task cancellation; Kotlin returns a RelayOperation with cancel(). |
| Flutter `cancellation` | Optional RelayCancellationToken; the host cancels its own action without a global handler. |
| Flutter `stackTrace` | Optional caught StackTrace for an error that would otherwise lack its original trace. |
| `options.onCollected` / Flutter `onCollected` | Optional callback receiving collected JSON and the actual PNG separately. Flutter uses one RelayCollected object. This local preview is not a receipt. |
| Swift `from: UIWindow?` | Optional window for PNG capture/window diagnostics. Replay uses the recorder's selected window. |
| Kotlin `activity: Activity?` | Optional screen for PNG capture/window diagnostics. Replay tracks the foreground host separately. |
| Kotlin result `callback` | Required success/failure result without a coroutine dependency. It runs on the main thread. |

Kotlin also needs the host `Application` when creating the client, for app information and system services without retaining an Activity.

For file parts, a field name identifies the form field. Browser File/Blob and RN FormData use their standard file metadata. Native byte attachments need a filename; local File/URL inputs can use their own name, while Kotlin Uri inputs require one. MIME type describes the file contents and defaults to `application/octet-stream` in the native builders. Text parts need only a name and value.

The SDK generates new submission IDs, invocation timestamps, input kind, SDK/device metadata, screenshot dimensions and HTTP headers. Supply a submission ID only for retry; the service generates the receipt id and receivedAt. Replay/media IDs and upload permissions are also issued by the service. Capture and file allowances are local SDK options.

The smallest setup is team, relay and key. Privacy, retry, cancellation, identity overrides and replay controls remain optional.

## Optional ten-second replay

Install the replay module only when your app needs recent screen history:

| Platform | Optional module | Recorder |
| --- | --- | --- |
| Swift | `RelayReplay` product | `RelayReplayRecorder` |
| Kotlin | `:replay` module | `RelayReplayRecorder` |
| Web | `@feedbackrelay/web/replay` | `createReplayRecorder` |
| React Native | `@feedbackrelay/react-native-replay` | `createReplayRecorder` |
| Flutter | `feedbackrelay_replay` | `RelayReplayRecorder` |

The recorder's tuning option is `fps`. Omit it for automatic mode (`"auto"` in JavaScript/Dart; `nil`/`null` in Swift/Kotlin). Swift can discover one foreground key window; use `setWindow(window)` for multiple scenes or a preferred window. Kotlin receives the host Application. Flutter native capture uses the engine host; Flutter web needs its explicit capture source. These supply capture context without additional OS permission prompts.

Read the optional recorder's `currentFPS` (`currentFps` in Kotlin; `await recorder.currentFps` in Flutter) for its selected adaptive/fixed capture rate. This is a target, not measured encoded/delivered FPS. It is absent/null while inactive, backgrounded, unavailable or destroyed. Reading it adds no SDK sampling timer or upload; your app owns any label refresh.

Pass the recorder through the local `replay` client option. Swift supplies it to `RelayClient`; Kotlin/web/RN include it in client configuration. Share one recorder among clients using the same backend, team, app and FPS policy. Only one recorder can capture at a time per native process or browser page; conflicting scopes/settings or a still-retiring recorder can omit video. Retiring one client must not destroy a recorder still used by another. Clear history on logout or when the host wants to discard it; destroy the recorder when no longer needed. Platform guides show setup and ownership.

History is fixed at ten seconds. Automatic capture starts at one frame per second (fps) and adapts between 1 and 5 fps; fixed capture accepts 1–10 fps. Invalid rates, including zero, fall back to automatic mode. Zero never means off. Video is silent H.264 MP4, at most 720 pixels on its longest edge and 2 MiB per clip, targeting 500 kbit/s. Recording may yield a shorter clip or no clip. It adds no audio, gestures or SDK UI. Active recording has a separate CPU, memory and battery cost from one-shot device diagnostics.

A 500,000-bit/s target over ten seconds is about 625,000 bytes (610.35 KiB) before MP4 overhead. Actual encoder output varies; 2 MiB is the hard clip cap. The 2 MiB compressed ring and 8 MiB retained-data budget are not total app RAM limits: renderer/raster copies and platform codec/GPU buffers add memory. CPU use, peak RAM and battery impact have not been benchmarked. See the [measurement record](VALIDATION.md) for code-size measurements and deferred checks.

A client/per-send screenshot prohibition also suppresses video. When a replay provider is selected, no PNG is taken, even when video cannot be attached. The normal event is accepted first. Video delivery then runs as best effort without making the caller wait for media; the event receipt stays unchanged. An upload, encoding or replay failure cannot turn that accepted event into a failed send.

A replay retry keeps the original history for its submission ID. It never substitutes newer activity. The [replay contract](CONTRACT.md#optional-ten-second-replay) defines budgets, media status and server endpoints.

Auto can remain at 1 FPS when capture cost or resource limits leave no room for a higher rate. See the [exact automatic FPS rules](CONTRACT.md#automatic-fps-rules) for thresholds, platform differences and timing; three healthy checks do not guarantee an increase at a fixed elapsed time.

### Play a local preview before sending

The optional recorder can export its current history without sending an event or contacting the Relay service. This is separate from `onCollected`, which supplies JSON plus an optional PNG, never video. Your app supplies the player. A preview can be unavailable while history starts, when recording is prohibited, or when the encoder/worker is unavailable.

Only one local preview can be held at a time. It shares the recorder's existing lease, worker, byte and expiry limits; it does not create a second recorder. Native and Flutter-web URIs are borrowed: retain the lease or copy media before releasing it. Clean up host-owned copies. Browser JavaScript, including RN web, returns a Blob; the host creates/revokes its display URL. Release the SDK preview promptly; `clear`, `destroy` and expiry can invalidate SDK-owned clips. Preview creates no receipt or automatic upload. A later send freezes that send's own event history.

## Submission flow

1. Record the invocation time and preserve any pre-event replay history. Copy explicit data/context, collect available diagnostics and validate local options/files.
2. For a client without replay, capture a permitted app-only PNG. Capture failure or a five-second budget permits data without an image. Replay replaces this capture.
3. If supplied, call `onCollected` once with the completed local snapshot and optional PNG, before any ticket, upload or event request. Flutter passes a RelayCollected object.
4. Upload any PNG through its ticket, then submit JSON or real multipart data to the configured relay URL.
5. Validate the event receipt and, for replay, schedule the separate media follow-up without waiting for it. Return the same event receipt so your app can show the outcome.

A PNG upload failure fails the submission; it is not silently dropped. For an oversized PNG, your app can offer a retry without capture. Replay media has different failure behavior: its best-effort follow-up never changes an accepted event. Neither path adds automatic event retries or a persistent queue.

## Inspect collected data locally

Pass `onCollected` in the send options to inspect the collected submission before delivery. Its JSON value is the first argument, or `RelayCollected.json` on Flutter. It contains `submission` (the version-2 envelope) and optional ordered `formData` text/file descriptors. The JSON includes only a PNG descriptor, not bytes, keys or internal file URIs; explicit app data/context remain unchanged.

The optional PNG value is the **actual image from that send's capture**, without another capture: Swift Data, a detached Kotlin ByteArray, a browser Blob (also RN web), a borrowed native RN file URI or Flutter's host-owned Uint8List at `RelayCollected.screenshot`. Data/bytes/Blobs can be retained by your app. Native RN must synchronously copy its URI before the callback returns; an asynchronous copy is too late. The SDK creates no display object URL. No PNG is supplied when capture is absent or replay is configured. Video uses the optional recorder's local preview API instead.

The callback runs once after successful collection/validation, before Relay delivery requests. A later delivery failure does not remove a host-owned preview. Invalid input or early cancellation may produce no callback. Observer errors are contained; web/RN do not await returned Promises. Omit the observer to avoid preview serialization/copies; the SDK adds no viewer. Clean up your own image/object URLs or files when replacing them. Only a receipt confirms acceptance. See the [types and ownership](CONTRACT.md#local-collection-observer) and platform examples.

## Failure behavior

The SDK displays no error UI and installs no global error handler. Unavailable device readings are omitted; PNG capture failure continues without an image. Invalid local setup, validation, required delivery and PNG upload failures stop the send without reporting success. Replay failure leaves the accepted receipt intact; its status belongs to the service's separate media record.

On web and React Native, an ignored `send()` promise has an internal rejection handler, so background reporting can use `void client.send(error)`. Flutter similarly observes the original send Future internally. Original results still reject/throw when awaited. Catch errors in your own async functions and chains when handling the result. Swift reports failure through `async throws`; use `try?` for background reporting. Android delivers a failed `Result` to the callback and contains ordinary callback exceptions.

Client construction and context validation can still reject invalid setup synchronously. Handle these in the host's setup code. SDK error handling cannot recover process termination, exhausted memory or failures in arbitrary host code. Plain HTML actions still navigate to the server response; use JavaScript enhancement for an in-page result.

## IDs, retry and cancellation

`relayId` is required at initialization and fixes the destination configuration. Sending takes only data/options; it cannot change the relay. `submissionId` identifies one occurrence. Let the SDK generate a submission ID for new work. If delivery fails, preserve the original input/files and the ID on the send error for a deliberate retry. Do not reuse the ID for a new occurrence.

An ordinary retry takes fresh diagnostics and may take a fresh PNG. A replay retry preserves the original history; expired/unavailable history is omitted, never replaced by newer activity. The server must deduplicate team/submission IDs: if an earlier attempt was accepted before its response was lost, retry returns the original receipt. Cancellation stops owned work where possible, but cannot retract data already accepted.

JavaScript uses an `AbortSignal`, Swift uses Task cancellation, Kotlin returns a cancelable operation, and Flutter accepts a RelayCancellationToken. `destroy()` is terminal, idempotent and cancels owned work. Clear identity context on logout; cancel old identity's in-flight work first if it must not finish.

## Privacy and limits

Screenshots and replay frames may contain personal information. Native images have no automatic masking. The standalone web SDK excludes password fields, iframes, `data-relay-private` elements and configured private selectors; DOM rendering remains approximate. Flutter web captures a selected painted subtree without DOM-selector masking. No screen-sharing request is used.

For iOS replay, your app supplies explicit consent and a recording indication under [Apple guideline 2.5.14](https://developer.apple.com/app-store/review/guidelines/#software-requirements). The SDK adds no consent or recording UI. Keep the bundled privacy manifests, including the replay timing declaration.

Device details are collected once per send from a fixed list, without a permission prompt or background monitoring. Native `batteryLevel` is a fraction from 0 to 1; multiply by 100 for a percentage and show Unavailable when absent. Simulator/emulator battery readings may be unavailable. Web intentionally omits battery data. Optional replay separately samples local capture/resource signals while recording; it uploads no device-vitals timeline. Missing values remain absent. No persistent device IDs, user-assigned names, location, clipboard, disk scans, intercepted logs or network traffic are collected. See the [field reference](CONTRACT.md#device-information-and-units) for units and platform differences. Host apps still need accurate privacy disclosures.

Limits are 64 KiB each for exact JSON/context, 32 levels/10,000 values for exact JSON, 32 KiB for diagnostic output, 128 KiB for JSON metadata and 8 MiB for a captured PNG. Local file allowances protect the device; client checks are not an abuse boundary. Multipart structural guards remain 1,000 caller parts and 64 KiB field names/text values. Size limits use encoded UTF-8 bytes. The service must enforce its own validation, permissions and abuse controls.

Plain HTML can submit named fields and files without JavaScript; it has no SDK diagnostics or screenshot. See the [web guide](web/README.md#plain-html-without-javascript).
