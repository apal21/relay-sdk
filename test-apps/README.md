# Run the local test apps

These apps let you test the current SDKs without a backend. Reports are handled locally and shown in the host app. A successful test submission does not mean data was uploaded.

These are local-mode clients, so their screenshot/shake/shortcut controls are intentionally local. Production clients use one `triggerId` to fetch backend settings and POST reports to the same trigger URL. `invoke(data)` follows the backend type: `form` opens feedback with attached data; `event` sends data/errors without UI. These apps keep their backend-free form examples and do not contact a hosted trigger service. SDK tests cover the connected paths; the platform SDK guides show their setup.

The report panel also shows the [documented device diagnostics](../sdk/CONTRACT.md#4-device-information-and-units). To check them, submit a local report with screenshots disabled, inspect the JSON, then change appearance/text size and open a new report. New supported readings should appear without a permission prompt. A failed attempt and its retry keep the original report ID and diagnostic snapshot; a new opening takes a new snapshot. Missing optional fields are expected on unsupported devices or browsers. None of these test apps needs extra permissions or libraries for diagnostics.

Four projects cover five targets:

| Folder | What you run | Detailed guide |
| --- | --- | --- |
| `android/` | Native Kotlin app on Android | [Android](android/README.md) |
| `ios/` | Native Swift app on iOS | [Swift](ios/README.md) |
| `expo/` | The same React Native app on Android and iOS | [Expo](expo/README.md) |
| `web/` | TypeScript app in a browser | [Web](web/README.md) |

The SDK form itself remains a text box, optional screenshot, Submit and Close. Extra controls in these hosts are for testing settings and submission outcomes.

## 1. Prepare your computer

The shell commands below use macOS, which is required for the iOS builds. Web and Android can also be developed on other systems; use their platform setup instructions and paths.

Install only the tools needed for the app you choose:

| App | Tools |
| --- | --- |
| Web | Node.js 24.15 or a newer 24.x release, plus npm |
| Native Android | Android Studio, JDK 17, Android SDK Platform 36, Build-Tools 36.0.0 and a device/emulator |
| Native Swift | Xcode and an installed iOS 15+ simulator runtime |
| Expo Android | Node/npm, Android tools above, NDK 27.1.12297006 and CMake 3.22.1 |
| Expo iOS | Node/npm, Xcode, an installed iOS 16.4+ simulator runtime and CocoaPods |

Node runs JavaScript development tools; npm installs their packages. The browser app itself does not run Node. The documented setup was checked with Node 24.15, npm 12 and Xcode 27.2. Older Node releases may import the built SDK but fail with this checkout's development tools.

### Node and npm

1. Install a supported 24.x version from [Node.js downloads](https://nodejs.org/en/download). The installer includes npm; you do not need a separate global Vite or Expo installation.
2. Open a new Terminal window so it sees the installation.
3. Run `node --version` and `npm --version`. If either command is missing, finish Node setup before continuing.

### Android tools

1. Install [Android Studio](https://developer.android.com/studio) and complete its setup wizard.
2. Open **Tools → SDK Manager** in a project, or open SDK Manager from the welcome screen. Install Android SDK Platform 36. Under **SDK Tools**, install Platform-Tools, Build-Tools 36.0.0 and Android Emulator. Expo/RN builds also need the NDK and CMake versions in the table; use **Show Package Details** to select specific versions. See [Google's NDK/CMake instructions](https://developer.android.com/studio/projects/install-ndk).
3. Install JDK 17 if it is missing. A JDK contains the Java tools used by Gradle, Android's build tool. Verify `java -version`; on macOS, `/usr/libexec/java_home -v 17` must find the installation. Select JDK 17 as the Gradle JDK in Android Studio too.
4. In Android Studio's Device Manager, create and start an Android virtual device, or connect a phone with USB debugging enabled. An **emulator** is a virtual Android device running on your computer. Choose it as the app's run target.
5. Note the SDK installation path shown by SDK Manager. The commands below use its usual macOS path, `$HOME/Library/Android/sdk`; replace it if yours differs.

Gradle wrappers are included in the projects and download their pinned versions. Do not install or upgrade Gradle globally for these examples. Native Android and Expo have different build-tool versions; keep the supplied project settings.

### iOS tools

1. Install Xcode from Apple and open it once to finish setup.
2. In **Xcode → Settings → Components**, install an iOS simulator runtime. A **simulator** is a virtual Apple device. See [Apple's component instructions](https://developer.apple.com/documentation/xcode/downloading-and-installing-additional-xcode-components).
3. Check `xcodebuild -version` in Terminal. It should identify the full Xcode installation, not only Command Line Tools.
4. For Expo iOS only, install CocoaPods using its [getting-started guide](https://guides.cocoapods.org/using/getting-started.html), then check `pod --version`. CocoaPods installs and links native dependencies. The standalone Swift app does not need it.

Xcode 27 shows simulated devices in **Device Hub**; older Xcode versions use **Simulator**. The guides cover both names.

## 2. Start in the correct folder

The **project root** is the repository folder containing `sdk/` and `test-apps/`. Open Terminal there, or run:

```sh
cd "/path/to/relay-sdk"
```

Replace `/path/to/relay-sdk` with the actual folder path. `cd` changes Terminal's current folder. `npm run NAME` runs the named script from that folder's `package.json`.

Each platform section below starts from the project root. Open a new Terminal at that root before switching sections; do not run their `cd test-apps/...` commands from inside another test app.

Development servers keep running and printing logs. Leave that Terminal open while testing. Press **Control+C** to stop a server; it is not a stalled build.

## 3. Run the browser app

From the project root:

```sh
cd test-apps/web
npm run setup
npm run dev
```

`setup` first packs the local web SDK, then installs it and the app's tools. It also installs missing SDK build dependencies. This works before a `.tgz` package exists; do not run `npm ci` in the test app before preparing its local package.

When Vite, the browser development server, prints its address, open **http://127.0.0.1:4174/**. You should see Open feedback, capture/shortcut controls and a last-report panel. The optional shortcut is **Ctrl+Shift+Y**. Leave Vite running while using the page.

See the [web guide](web/README.md) for each test and troubleshooting.

## 4. Run the Expo app on Android

From a new Terminal at the project root, with an emulator/device ready:

```sh
cd test-apps/expo
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
npm run setup
npm run android
```

The Expo command generates its native project, builds and installs the app, starts **Metro** and launches the app. Metro serves JavaScript to this installed native app during development. The first build downloads dependencies and can take several minutes.

Wait for **Ready. Native SDK; local callback only.** inside the app before opening feedback. **Expo Go cannot load this SDK.** You do not need EAS, an Expo account or the `expo-dev-client` package for this example.

This project is pinned to Expo 57.0.34, React Native 0.86.3 and React 19.2.3, matching the supported SDK versions. The [Expo guide](expo/README.md) explains the native shake hook and configuration.

## 5. Run the same Expo app on iOS

Stop the Android emulator first if your computer cannot comfortably run both mobile runtimes. From a new Terminal at the project root:

```sh
cd test-apps/expo
npm run setup
xcrun simctl list devices available
npm run ios -- --device "iPhone 18 Pro"
```

Replace `iPhone 18 Pro` with an available simulator name from the list, keeping the quotes. A device's listed UUID also works. Expo builds and installs the native app, starts Metro and opens the selected simulator/Device Hub. Wait for the Ready message.

If Metro is already serving this Expo project on port 8081, use a second Terminal in `test-apps/expo` and add `--no-bundler` instead of starting another server:

```sh
npm run android -- --no-bundler
# Or, for iOS:
npm run ios -- --device "iPhone 18 Pro" --no-bundler
```

To restart only Metro for an installed app, run `npm start` from `test-apps/expo`. This example serves localhost for emulators/simulators. A physical phone needs an appropriate LAN or USB connection; see the [Expo guide](expo/README.md) before trying one.

## 6. Run native Android

From Android Studio, open the `test-apps/android` folder, finish Gradle sync, select `app` and run it on your device/emulator. Do not open only its `app/` subfolder.

For Terminal installation, start a device/emulator and use a new Terminal at the project root:

```sh
cd test-apps/android
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
./gradlew --no-daemon --max-workers=2 :app:installDebug
"$ANDROID_HOME/platform-tools/adb" shell am start -n dev.feedback.testapp.android/.MainActivity
```

The app should display its feedback button and test controls. If several devices are connected, select one as described in the [Android guide](android/README.md). The native Kotlin app does not need Node, Metro, NDK or CMake.

## 7. Run native iOS

From a new Terminal at the project root:

```sh
open test-apps/ios/FeedbackSwiftTest.xcodeproj
```

In Xcode, choose the **FeedbackSwiftTest** scheme, select an iPhone simulator and press **Run**. The scheme tells Xcode which app to build. The project links the local Swift package automatically. No npm or CocoaPods step is required.

Use the [Swift guide](ios/README.md) for command-line builds, selecting a simulator and installing the app. After enabling shake in the host, use **Controls → Shake** in Device Hub, or **Device → Shake Gesture** in older Simulator versions.

## 8. Test the same flow on each app

1. **Open:** press Open feedback. The SDK captures the host app before showing its form, when capture is enabled and available.
2. **Submit:** enter text and use the local success mode. The form closes and the host displays report metadata.
3. **Remove:** open another draft and remove the preview before submitting. The report should omit its screenshot.
4. **Disable:** turn capture off in the host, then open a new draft. It should have no image.
5. **Retry:** choose fail-once mode before opening. Submit, inspect the error and retry. The report ID stays the same; the next attempt succeeds.
6. **Cancel:** choose wait-for-cancellation mode, submit, then Close. The draft disappears and the handler is canceled.
7. **Trigger:** enable mobile shake or the web shortcut, then try it while the app/page is in the foreground.

The host displays metadata, not image bytes. React Native shows a screenshot file URI only while its handler is running; a `released` marker afterward is expected. Failure can keep the image in the form while deleting that attempt's file; retry supplies a new URI.

## 9. Pick up SDK changes

Native Android and Swift link the source SDK projects directly. Edit the SDK, then rebuild the app.

Web and Expo install packed SDK copies. After editing an SDK, run `npm run setup` in the corresponding test-app folder. The shared `prepare-sdk.mjs` helper rebuilds/packs the SDK and explicitly reinstalls the tarball so the app uses the new copy.

Restart/reload the web app after updating. Rebuild Expo after native SDK changes. When changing Expo native configuration, run `npm run prebuild` in `test-apps/expo`, then rebuild. Prebuild regenerates the ignored native `ios/` and `android/` folders; put repeatable customizations in `app.config.js` or its config plugin instead of hand-editing generated files.

## 10. Troubleshoot local setup

| Problem | Next step |
| --- | --- |
| A command says `package.json` or a script is missing | Check the current folder. Use the app directory named by that command block. |
| The local `.tgz` cannot be found | Run `npm run setup` in web/Expo. It packs the SDK before installing the app. |
| The server port is already in use | Keep the existing server for the same project, or stop its Terminal with Control+C. For an existing Metro server, use `--no-bundler`. |
| Expo cannot find the native SDK | Use this app's native build, not Expo Go. Rerun setup and rebuild after native package changes. |
| `java_home` cannot find version 17 | Install JDK 17 and reopen Terminal; check `/usr/libexec/java_home -v 17`. |
| Android cannot find its SDK or device | Confirm `ANDROID_HOME`, SDK Manager's path and the running emulator/USB device. See the Android guide. |
| iOS has no selectable simulator | Install an iOS runtime in Xcode Components and list available devices again. |
| An emulator is slow or stays blank | Follow the resource notes below; run one mobile runtime at a time before diagnosing SDK code. |

On the tested 16 GB Mac, running Android and iOS together caused memory pressure and delayed startup frames. Stop one before starting the other; Metro can stay running. The Pixel 10/API 37 emulator was verified with **3 GB RAM and automatic graphics**. Its earlier 1.5 GB/software-rendering session stalled. To use the verified settings without editing the saved AVD, start it before running the app:

```sh
"$HOME/Library/Android/sdk/emulator/emulator" -avd Pixel_10 -memory 3072 -gpu auto
```

Use your own available AVD name if different. This is an emulator resource setting, not an SDK memory requirement.

## What was verified

| Date | Consumer checks completed |
| --- | --- |
| 29 November 2026 — trigger support | Refreshed web/Expo archives installed; web production build and Expo type checking passed. The packed Kotlin adapter and Swift/Objective-C++ pod target compiled with regenerated invocation bindings. Complete Expo apps were not relaunched for this change; these hosts remain backend-free form examples. |
| 28 November 2026 | Native Kotlin and Swift built, installed and launched. A local Swift report was observed. Both Expo native targets built and displayed Ready; repeated prebuild checks preserved their native hooks. The web consumer passed Chromium flows for capture, private exclusions, submission, retry, image removal/disabling, cancellation and shortcuts. |
| 29 November 2026 — backend configuration | Web production build and Expo type checking passed with refreshed SDK archives. The SDK's Kotlin adapter and Swift/Objective-C++ pod target compiled in the existing Expo consumer with regenerated bindings. These were SDK target checks, not another full Expo app launch. The consumer examples remain in local mode. |
| 29 November 2026 | Refreshed packed SDKs installed in the web/Expo consumers; web production build and Expo TypeScript check passed. The complete Expo native apps were not rebuilt for the diagnostics-only update. |

The Expo baseline is 57.0.34 with React Native 0.86.3 and React 19.2.3. The separate native projects use their own documented toolchains. A Ready message confirms initialization, not every submission or physical gesture. SDK unit, browser and native-fixture coverage is recorded separately from these consumer checks.

These checks do not replace testing physical-device shake or every host-specific surface. See [SDK verification](../sdk/VALIDATION.md) for exact results, versions and remaining limits. All submission modes here are local; no hosted backend is being tested.
