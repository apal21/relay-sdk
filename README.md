# Feedback SDKs

Small feedback SDKs for iOS, Android, React Native and the web. A backend trigger chooses whether to open a fixed feedback form or send supplied data without UI. The form has a text area, an optional screenshot, **Submit** and **Close**. App and device diagnostics accompany either report.

Choose a custom asynchronous submission handler or built-in delivery to a compatible feedback API. A local handler lets you integrate the form without a server. Server implementation and deployment are outside this repository.

## Get the source

```sh
git clone https://github.com/apal21/relay-sdk.git
cd relay-sdk
```

The repository root is the folder containing `sdk/` and `test-apps/`. In the guides, replace `<repo>` with this folder's absolute path. Keep quotes around paths containing spaces.

## Integrate an SDK

Each guide starts with requirements and installation, then provides working code for your own app. No separate consumer app is required.

| Platform | Minimum requirement | Guide |
| --- | --- | --- |
| Native iOS | iOS 15, Swift 5.9 | [iOS](sdk/ios/README.md) |
| Native Android | Android API 24, JDK 17 | [Android](sdk/android/README.md) |
| React Native | RN 0.86.3, New Architecture | [React Native](sdk/react-native/README.md) |
| Web | Modern browser; no UI framework required | [Web](sdk/web/README.md) |

The integration flow is the same:

1. Install the SDK in your app.
2. Create one client with your service values; it loads the backend's settings before enabling feedback.
3. Call `invoke(data)` from a button or your own error handler. Use one trigger ID per client.
4. Configure the trigger type, capture and optional shake/shortcut in the backend; keep app context and privacy exclusions in the host.
5. Complete submission only when your handler's work finishes, and release the client when its owner is retired.

## Repository layout

```text
sdk/         SDK source, independent integration guides and SDK tests
test-apps/   Separate consumer apps and their own setup guides
```

For optional hands-on SDK testing, follow the [consumer-app guide](test-apps/README.md). Those apps handle reports locally and do not upload feedback. Their setup and operating instructions stay in that folder.

## Reference

- [SDK overview](sdk/README.md): common behavior, defaults and delivery modes.
- [Report contract](sdk/CONTRACT.md): fields, units, image lifetime and retry rules.
- [Verification](sdk/VALIDATION.md): completed SDK checks, size measurements and known limits.

React Native packaging stages the canonical Swift and Kotlin implementations. Edit the native source in `sdk/ios` or `sdk/android`, not generated `native/` copies. Tests and development tools are excluded from distributed SDK runtime code.

The packages have not been published to registries. Licensing remains `UNLICENSED`; no repository license has been selected yet.
