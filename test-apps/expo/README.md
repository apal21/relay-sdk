# Expo native feedback test app

This is the recommended local test host for the React Native feedback SDK. One project runs on Android and iOS, using the SDK tarball from this repository. The native SDK owns the feedback form, screenshot preview/removal, and diagnostics; this app provides controls and a local submission callback.

You can test feedback without a backend. The callback can succeed, fail once for a report, or wait until Close cancels it. Nothing in that callback uploads a report. The SDK also supports [direct backend delivery](../../sdk/react-native/README.md#7-use-built-in-delivery); this app intentionally configures local callbacks instead. No publishable key or service credentials are configured here.

## Requirements

The commands below are for local Android emulators and iOS simulators. [Install Node.js](https://nodejs.org/en/download), selecting the 24.x release line, and npm first. The verified setup used macOS and Node 24.15/npm 12; use Node 24.15 or a newer compatible 24.x release.

The app is pinned to **Expo 57.0.34, React Native 0.86.3, and React 19.2.3** to match the SDK. Keep these versions together. Native code, New Architecture, autolinking, and Codegen are required: installing JavaScript alone cannot add this SDK to an app. See the [SDK guide](../../sdk/react-native/README.md) for those terms and the public API.

### Android setup

1. [Install Android Studio](https://developer.android.com/studio/install). Open its SDK Manager and install Android SDK Platform **36**, Build-Tools **36.0.0**, Platform-Tools, Android Emulator, NDK **27.1.12297006**, and CMake **3.22.1**. React Native's native build uses the NDK and CMake. Under **SDK Tools**, select **Show Package Details** to choose these versions.
2. Install **JDK 17** and configure `JAVA_HOME` and `ANDROID_HOME` using the [React Native environment guide](https://reactnative.dev/docs/0.86/set-up-your-environment). `ANDROID_HOME` is the SDK location displayed by Android Studio.
3. [Create an Android virtual device](https://developer.android.com/studio/run/managing-avds) in Device Manager, download a system image, and start it. The SDK's Android minimum is API 24; the checked emulator here was Pixel 10/API 37.1.

The checked Expo defaults use Gradle 9.3.1, AGP 8.12, and Kotlin 2.1.20. You do not need to copy compiler-version overrides from a different host project.

### iOS setup

1. On macOS, [install Xcode](https://developer.apple.com/xcode/resources/), open it once, and complete its initial setup.
2. Select Xcode's command-line tools in **Xcode → Settings → Locations**, then install an iOS simulator runtime under **Settings → Components**. The [Expo simulator guide](https://docs.expo.dev/workflow/ios-simulator/) explains these steps.
3. [Install CocoaPods](https://guides.cocoapods.org/using/getting-started.html) so `pod install` is available.

This Expo app targets **iOS 16.4 or later**, so choose a compatible device or simulator. The underlying React Native SDK supports iOS 15.1 or later in a compatible bare app. This host was built with Xcode 27.2 and launched on an iPhone 18 Pro/iOS 27 simulator. Xcode 27 uses **DeviceHub**; Expo 57's CLI supports it.

### Resource settings used locally

On the checked 16 GB Mac, run **one mobile emulator at a time**: stop Android before testing iOS, or shut down the iPhone before testing Android. Metro can remain running.

Pixel 10/API 37.1 reached Ready with **3072 MiB RAM and automatic graphics**. An earlier 1536 MiB/software-rendering session stalled. Set the emulator's RAM and graphics in Android Studio, or, if your saved AVD is named `Pixel_10`, start it with:

```sh
"$ANDROID_HOME/emulator/emulator" -avd Pixel_10 -memory 3072 -gpu auto
```

Use your actual AVD name; `emulator -list-avds` lists installed AVDs when the emulator tool is on PATH. These settings describe the observed local setup, not a guarantee for every startup issue.

## Setup

From the repository root:

```sh
cd test-apps/expo
npm run setup
```

The setup helper installs missing SDK build dependencies, packs the current `sdk/react-native`, and installs that `.tgz` plus this app's dependencies. Installing the tarball avoids a source symlink into the SDK's development `node_modules` and a second React copy. You do not need to run npm commands in the SDK directory first.

Initial dependency and native-tool downloads need network access. This workflow uses local builds; no Expo sign-in, EAS, or hosted build service is required.

## Run Android

Start one Android emulator in Android Studio. Keep the iOS simulator shut down on the checked Mac.

In **terminal 1**, from the repository root:

```sh
cd test-apps/expo
npm start
```

Leave this terminal running. It serves Metro on port **8081**, targets this custom native app, and limits Metro to two workers.

In **terminal 2**, also from the repository root:

```sh
cd test-apps/expo
npm run android -- --no-bundler --port 8081
```

Expo generates the native project if needed, builds it, installs it, and launches it. Wait for **Ready. Native SDK; local callback only.** in the app. If multiple devices are available, add `--device` to choose one interactively.

For a one-terminal first run, `npm run android` can also start Metro automatically. The two-terminal flow above makes the running server and port explicit.

## Run iOS

Stop the Android emulator first on the checked Mac. Keep terminal 1 running Metro as above.

In terminal 2, from `test-apps/expo`:

```sh
npm run ios -- --device 'iPhone 18 Pro' --no-bundler --port 8081
```

Replace the name with an installed simulator. To list available names and UDIDs:

```sh
xcrun simctl list devices available
```

You may pass a UDID instead of the name. Without `--device`, Expo selects a simulator using its normal selection flow. The command generates the native project, installs pods when needed, builds, installs, and launches the app. Wait for the Ready status.

### Metro, native builds, and stopping

**Metro** serves the JavaScript/TypeScript bundle to the installed Debug app. **The native build** compiles Swift/Kotlin and the SDK bindings into that app. JS edits usually refresh through Metro; native edits require rebuilding.

`--no-bundler` means use the existing Metro server rather than starting another one. Both terminals must use the same port. If you choose another port, pass it to both `npm start -- --port 8090` and the native run command's `--port 8090`.

Stop Metro with **Ctrl+C** in terminal 1. The app remains installed; restart `npm start` before using it again. Stop or shut down an emulator through Android Studio or DeviceHub when switching platforms.

**Expo Go cannot load this SDK.** This app also does not require the `expo-dev-client` package: its `--dev-client` start flag selects Metro's custom native app mode, while Expo's run commands build and launch this app's own binary. Do not switch the Metro launch target to Expo Go. See [Expo's local debug-build guide](https://docs.expo.dev/guides/local-app-development/) and [CLI reference](https://docs.expo.dev/more/expo-cli/) for the distinction.

The checked `--localhost` setup is for local simulators/emulators. A physical phone needs explicit networking, such as Expo's LAN mode on the same trusted Wi-Fi, plus its normal device/signing setup; localhost on a phone is not your computer. Physical-device setup and shake delivery are not established by these simulator checks.

## Try the feedback flow

Once Ready appears:

1. Tap **Open feedback**. Enter nonblank feedback, inspect the screenshot, and optionally remove it before Submit.
2. Leave **Accept locally** selected to resolve the handler after a short delay. The native form closes.
3. Select **Fail once per report**, open a new draft, and Submit. The form retains the draft and report ID after the first rejection. Submit again to succeed.
4. Select **Wait until Close**, open and Submit, then use the native **Close** action. The pending handler receives an aborted signal.
5. Toggle **Capture screenshot** before opening another draft to try a text-only report. Enable **Open on shake** to try the opt-in automatic trigger.

The host displays the last report's diagnostics and app-provided context. PNG bytes remain native. A temporary screenshot URI is displayed only while that callback is active; after resolution, rejection, or cancellation it is marked released. A retry receives a new temporary URI even if its native preview and report ID stay the same. Read/copy files before a handler settles in your own integration.

RAM, power/thermal and display/layout fields come from the underlying native SDK. iOS reports app memory headroom; Android reports available system memory. These are different measurements. After updating the SDK, run setup again and rebuild the native app to see new fields; a JavaScript refresh cannot update compiled native code. No Expo or device-information library is added. See the [field reference](../../sdk/CONTRACT.md#4-device-information-and-units) for supported values.

React StrictMode is enabled to exercise SDK setup/cleanup. The pending and failure modes are local test behavior, not a transport implementation.

## Update the SDK or native configuration

From `test-apps/expo`:

```sh
npm run setup
npm run prebuild -- --clean
```

Restart Metro, then rerun the Android or iOS command above to build/install the updated binary. This is required for native SDK/binding changes; a JavaScript refresh alone cannot apply them.

The `--clean` flag recreates the ignored `android/` and `ios/` directories. Keep app configuration in `app.config.js` and native hooks in `plugins/with-feedback-shake.js`, rather than making hand edits inside generated folders. Pods are restored by the iOS run workflow when needed.

## iOS shake and scene support

Expo SDK 57's built-in scene delegate creates its own window. This app enables `expo-build-properties` → `ios.enableSceneSupport` for [Xcode 27/iOS 27 scene support](https://expo.dev/changelog/sdk-57).

The config plugin leaves scene/window creation intact and uses Expo's supported root-controller factory hook. Its plain `UIViewController` subclass forwards `motionEnded` through the SDK's public `FeedbackSDKWindow.forwardShake(in:)` method when UIKit routes that event through the normal responder chain. It never takes first-responder focus, replaces a scene window, or swizzles responders.

The plugin reserves shake for feedback on both platforms while keeping developer-menu and keyboard access enabled. Review this fixture-specific hook before adding Expo packages that supply their own root controller. Physical-device shake still needs testing on the devices you intend to support.

## Verify and troubleshoot

`npm run typecheck` checks this host's TypeScript. Repeated prebuilds produced identical native hooks. Both the Android arm64 Debug app and iOS arm64 simulator Debug app built and displayed Ready after native SDK initialization. See [the verification record](../../sdk/VALIDATION.md) for SDK tests, coverage limits, and size measurements; this startup check does not claim every feedback flow was exercised on every mobile device.

| Symptom | Check |
| --- | --- |
| Local `.tgz` missing or stale | Run `npm run setup`; it packs and explicitly reinstalls the current SDK |
| Native module unavailable | Use this installed native binary, rebuild after installation, and avoid Expo Go |
| Metro port busy / app cannot find the bundle | Keep one Metro instance for this app and use the same port in both terminals; stop an old server with Ctrl+C |
| iOS tools or simulator missing | Complete Xcode setup, select its command-line tools, install a simulator runtime, and make CocoaPods available |
| Android SDK/NDK/JDK missing | Check the exact versions above and the SDK Manager location used by `ANDROID_HOME` |
| Blank or very slow startup | Inspect Metro and native logs; check host swap, free disk, guest RAM, and graphics settings. The one-emulator/3 GB/automatic-graphics setup resolved the observed local stalls |
| Shake opens a developer menu or stops after config edits | Regenerate native projects and rebuild so the checked config plugin is applied |
| A screenshot URI no longer opens after retry/failure | It is a per-attempt private file; the test host intentionally does not retain a durable copy |
