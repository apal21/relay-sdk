# Relay SDKs

Small SDKs for sending app data and diagnostics directly to a compatible Relay API. Available for iOS, Android, React Native, Flutter and web. Your app owns its screens and forms; the SDK does not display UI.

Call `send` with JSON, errors, custom objects or multipart form data. JSON stays exact; errors and non-JSON objects become size-limited diagnostic summaries. Forms can include real files. Optional screenshots and inexpensive device details accompany SDK submissions.

An optional replay module can attach up to the preceding ten seconds as a silent video. It can also prepare a local playable preview before sending, without contacting the service. Your app owns playback. The module adds no controls, gestures or audio recording; the core SDK works without it.

A [plain HTML form](sdk/web/README.md#plain-html-without-javascript) can post directly without installing a package or adding a script.

## Start here

Install the package for your app:

| App | Install |
| --- | --- |
| Browser | `npm install @feedbackrelay/web` |
| React Native, including web | `npm install @feedbackrelay/react-native` |
| Optional React Native replay | `npm install @feedbackrelay/react-native-replay` |
| iOS | Add `https://github.com/apal21/relay-sdk-swift.git` in Xcode, starting at `0.1.1`; select `RelaySDK` and optional `RelayReplay` |
| Android | Add `implementation("app.feedbackrelay:relay-sdk:0.1.1")` using Maven Central; optional replay uses `app.feedbackrelay:relay-replay:0.1.1` |
| Flutter | `flutter pub add feedbackrelay:^0.1.1`; optional replay: `flutter pub add feedbackrelay_replay:^0.1.0` |

Choose your integration guide:

| Platform | Core minimum | Replay minimum | Guide |
| --- | --- | --- | --- |
| iOS | iOS 15+, Swift 5.9+ | iOS 15+; available H.264 encoder | [Swift](sdk/ios/README.md) |
| Android | API 24+ | Recording requires API 26+ | [Kotlin](sdk/android/README.md) |
| React Native | RN 0.86.3 New Architecture; iOS 15.1+/API 24+ or a supported browser | Android recording requires API 26+; browser replay needs WebCodecs/H.264 | [React Native](sdk/react-native/README.md) |
| Flutter | Flutter 3.44+/Dart 3.12+; iOS 15+/API 24+ or Flutter-supported web browser | Android recording requires API 26+; web needs WebCodecs/H.264 | [Flutter](sdk/flutter/README.md) |
| Web | Chrome/Edge 93+, Firefox 92+, Safari/iOS Safari 15.4+ | Chrome/Edge 94+, desktop Firefox 130+, Safari/iOS Safari 16.4+ with H.264 support | [TypeScript / HTML](sdk/web/README.md) |

See the [compatibility details](sdk/README.md#choose-a-platform) for host/build requirements and unsupported environments. These are source/API minimums; replay runtime coverage is still limited, as recorded in the verification guide. Firefox Android replay and Expo Go/React Native Legacy Architecture are unsupported. Plain HTML submission needs no SDK or JavaScript.

The npm packages are published at `0.1.3`; Flutter core is `0.1.1` and its optional replay addon remains `0.1.0`. These updates improve browser screenshot styles and Flutter web PNG sharpness. Swift/Maven remain `0.1.1`. Source archive steps in each guide are only for contributor changes.

This checkout prepares npm `0.1.4`, including the Android multipart upload fix. It is not published yet. Test-app registry defaults remain `0.1.3`; local archive setup includes the new source and requires a native rebuild.

Each integration follows the same steps:

1. Install the package in your app.
2. Create a client with your team ID, relay ID and publishable key. App identity is inferred; set `appId` only to override it. The default API address is `https://api.feedbackrelay.app`; set `baseUrl` for another compatible service.
3. Call `send(data)` from your own action. Optional screenshot/file settings stay in your app; there is no settings request, diagnostic flag or converter. Each client sends to its configured relay; create separate clients for separate destinations.
4. Await the receipt and show success or failure in your app. An optional per-send `onCollected(json, screenshot)` callback lets your app inspect collected data and the captured PNG before delivery, even when the network later fails. A preview is not proof of acceptance. Retry only when requested, using the original input and submission ID.
5. Destroy the client when retiring its owner.

SDK options belong to your app. The service still validates credentials and enforces its own limits when accepting data. The SDK installs no UI, global error interception or persistent queue.

Replay is opt-in and uses a rolling ten-second history. When selected, video replaces the PNG screenshot; unavailable video does not fall back to a PNG. The event is accepted first and its receipt stays unchanged while video delivery runs as a best-effort follow-up. Replay failure cannot turn an accepted event into a failed send.

Operational failures stay in the send result. Web/RN/Flutter also observe ignored send promises/Futures internally for quiet background reporting; await inside try/catch when your app needs the result. Optional device/capture failures omit unavailable details. See [failure behavior](sdk/README.md#failure-behavior) for setup errors and platform boundaries.

## Develop and test

Contributors can clone the repository:

```sh
git clone https://github.com/apal21/relay-sdk.git
cd relay-sdk
```

`sdk/` contains SDK source and independent integration guides. `test-apps/` contains consumer apps and a separate local test endpoint.

Use the [test-app guide](test-apps/README.md) to run one platform at a time. Its loopback endpoint needs no production account, database or AWS. The production backend is separate and excluded from this repository.

- [SDK overview](sdk/README.md): shared behavior and choosing an API.
- [API reference](sdk/CONTRACT.md): endpoints, payloads, limits, diagnostics and HTML submissions.
- [Verification record](sdk/VALIDATION.md): completed checks, checks still required for replay, and historical size measurements.
- [Distribution guide](sdk/DISTRIBUTION.md): accounts, package preparation and release steps for maintainers.

React Native and Flutter package the shared Swift and Kotlin sources. Edit those sources under `sdk/ios` and `sdk/android`, not generated package copies. Tests, examples and build tools do not ship as SDK runtime code.

The SDKs, examples and documentation in this repository are licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses.
