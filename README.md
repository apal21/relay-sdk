# Relay SDKs

Small SDKs for sending app data and diagnostics directly to a compatible Relay API. Available for iOS, Android, React Native and web. Your app owns its screens and forms; the SDK does not display UI.

Call `send` with JSON, errors, custom objects or multipart form data. JSON stays exact; errors and non-JSON objects are automatically turned into size-limited diagnostic summaries. Forms can include real files. Optional screenshots and inexpensive device details accompany SDK submissions.

A [plain HTML form](sdk/web/README.md#plain-html-without-javascript) can post directly without installing a package or adding a script.

## Start here

```sh
git clone https://github.com/apal21/relay-sdk.git
cd relay-sdk
```

The checkout contains:

| Folder | Contents |
| --- | --- |
| `sdk/` | SDK source, tests and independent integration guides |
| `test-apps/` | Minimal consumer apps and a separate local test endpoint |

Choose your integration guide:

| Platform | Requirements | Guide |
| --- | --- | --- |
| iOS | iOS 15+, Swift 5.9+ | [Swift](sdk/ios/README.md) |
| Android | API 24+, JDK 17 for builds | [Kotlin](sdk/android/README.md) |
| React Native | RN 0.86.3, New Architecture | [React Native](sdk/react-native/README.md) |
| Web | Modern browser; no framework required | [TypeScript / HTML](sdk/web/README.md) |

Each integration follows the same steps:

1. Install the package in your app.
2. Create a client with your team ID, relay ID and publishable key. The default API address is `https://api.feedbackrelay.app`; set `baseUrl` for another compatible service.
3. Call `send(data)` from your own action. There is no diagnostic flag or converter. Each client sends to its configured relay; create separate clients for separate destinations.
4. Await the receipt and show success or failure in your app. Retry a failed submission only when requested, using its original input and submission ID.
5. Destroy the client when retiring its owner.

Each send fetches current settings before capture or submission. The app chooses when to send; the SDK installs no UI, automatic error handler or background queue.

## Develop and test

Use the [test-app guide](test-apps/README.md) to run one platform at a time. Its loopback endpoint needs no production account, database or AWS. The production backend is separate and excluded from this repository.

- [SDK overview](sdk/README.md): shared behavior and choosing an API.
- [API reference](sdk/CONTRACT.md): endpoints, payloads, limits, diagnostics and HTML submissions.
- [Verification record](sdk/VALIDATION.md): completed checks and measurement limits.

React Native packages the shared Swift and Kotlin sources. Edit those sources under `sdk/ios` and `sdk/android`, not generated package copies. Tests, examples and build tools do not ship as SDK runtime code.

The packages are not published to registries. Licensing remains `UNLICENSED`; no open-source license has been selected.
