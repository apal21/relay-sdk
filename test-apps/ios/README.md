# Swift UIKit test app

This small app lets you try the native iOS feedback SDK without a backend, account, or project key. It links the real local package at `../../sdk/ios`; no SDK source is copied into the app.

## Requirements

- A Mac with Xcode and Swift 5.9 or later.
- An installed iOS Simulator runtime, or a physical iPhone/iPad with signing configured.
- This repository checkout, including `sdk/ios` and `test-apps/ios`.

The app and native SDK target iOS 15 or later. The React Native/Expo test app is [a separate project](../expo/README.md) with different native requirements. Use the [SDK guide](../../sdk/ios/README.md) when you are ready to integrate into your own app.

## 1. Setup

1. In Terminal, go to this repository's root, then run:

   ```sh
   cd test-apps/ios
   open FeedbackSwiftTest.xcodeproj
   ```

2. Wait for Xcode to resolve **FeedbackSDK** from `../../sdk/ios`. The product is already linked to the **FeedbackSwiftTest** app target. No package URL, CocoaPods, npm, or server configuration is needed.
3. Select the shared **FeedbackSwiftTest** scheme in Xcode's toolbar.
4. Select an installed iPhone simulator as the run destination. If none appears, install an iOS runtime using Xcode settings. For a physical device, choose a signing team under the app target's **Signing & Capabilities** first.

## 2. Run

### From Xcode

Choose **Product → Run** (⌘R). Xcode 27 opens simulated devices in [Device Hub](https://developer.apple.com/documentation/xcode/device-hub); older Xcode versions open Simulator. The app should show **Feedback SDK · Swift** and **Ready**.

### From Terminal

Run these commands from `test-apps/ios`, using the same Terminal session so the build-path variable stays available. This builds without booting a device and keeps generated files outside the repository:

```sh
FEEDBACK_IOS_BUILD="${TMPDIR:-/tmp}/cmdh-swift-test-build"
xcodebuild -project FeedbackSwiftTest.xcodeproj \
  -scheme FeedbackSwiftTest -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$FEEDBACK_IOS_BUILD" \
  CODE_SIGNING_ALLOWED=NO build
```

The resulting app is at `$FEEDBACK_IOS_BUILD/Build/Products/Debug-iphonesimulator/FeedbackSwiftTest.app`. This path is for the simulator build; it cannot be installed on a physical device.

List available simulators:

```sh
xcrun simctl list devices available
```

Choose an **iOS simulator** from that output. Copy its UUID in parentheses into the variable below. Use a device installed on your Mac rather than a model name copied from someone else's instructions:

```sh
FEEDBACK_IOS_SIM='PASTE-YOUR-SIMULATOR-UUID-HERE'
```

If the selected device says **Shutdown**, boot it:

```sh
xcrun simctl boot "$FEEDBACK_IOS_SIM"
```

Skip that command if it is already **Booted**. Open the device UI using the command for your Xcode version:

```sh
# Xcode 27:
open "$(xcode-select -p)/../Applications/DeviceHub.app"
```

```sh
# Older Xcode:
open -a Simulator
```

Wait for that device to finish booting, then install and launch:

```sh
xcrun simctl bootstatus "$FEEDBACK_IOS_SIM" -b
xcrun simctl install "$FEEDBACK_IOS_SIM" \
  "$FEEDBACK_IOS_BUILD/Build/Products/Debug-iphonesimulator/FeedbackSwiftTest.app"
xcrun simctl launch "$FEEDBACK_IOS_SIM" com.cmdh.feedback.test.swift
```

## 3. Try the feedback flows

1. Leave **Success** selected and tap **Open feedback**. The form should show a text area, a screenshot preview, Submit, and Close. Enter text and Submit. The sheet closes and the app shows the attempted report's JSON.
2. Open again and remove the screenshot before submitting. The JSON should have no `screenshot`. Turn **Capture screenshot** off and repeat to test capture being disabled before opening.
3. Select **Fail first**, open feedback, enter text, and Submit. The local callback rejects the first attempt so the SDK shows an error and keeps the form. Retry succeeds with the same report ID. A fresh draft gets a new ID and fails its own first attempt.
4. Select **Wait for Close**, open, enter text, and Submit. The callback stays pending indefinitely; there is no timer that turns it into success. Tap Close in the SDK form. The app should report cancellation, and you can open a new draft.
5. Enable **Open on shake**. In Xcode 27 Device Hub choose **Controls → Shake**; in older Simulator choose **Device → Shake Gesture**, or shake a physical device. See [Apple's Device Hub controls](https://developer.apple.com/documentation/xcode/interacting-with-your-app-in-device-hub). Shake starts disabled and is independent from screenshot capture.

**Last submitted report** is a scrollable JSON view updated whenever the callback receives a submission attempt, including failed attempts. It contains message, stable report ID, invocation context, and device diagnostics. A screenshot is represented by MIME type, dimensions and byte size; PNG bytes are not displayed or uploaded by this local handler. Blank text cannot be submitted.

For the new diagnostics, inspect `memoryTotalBytes`, `memoryAvailableAppBytes`, `lowPowerMode`, `thermalState`, appearance/text-size settings and display/inset values. App memory headroom is not free device RAM; simulator values can describe the Mac host. Change system appearance or text size, return to the test app and open a new report to take another snapshot. No disk-space or permission-status collection is added. See the [field reference](../../sdk/CONTRACT.md#4-device-information-and-units) for units and optional values.

The chosen submission mode is copied into context when feedback opens. The app uses that snapshot even if its settings later change. Reports remain local and in memory; there is no history service or persistent queue.

## 4. Update the app or SDK

1. Edit [App.swift](App.swift) to change this test host. It contains the app/scene entry points, UI controls, local callback, cancellation handling, and explicit `FeedbackShakeWindow` integration.
2. Edit the canonical sources under `../../sdk/ios` to change the SDK. The local package reference uses those files directly; no copying, version update, or registry publication is required.
3. Build and run again in Xcode, or repeat the Terminal build, install, and launch steps above. An already-installed app does not update merely because source files changed.

The controller retains one client. The scene constructs its shake-aware window explicitly, and destroying the owning scene shuts down that client and cancels pending submission work. There are no copied SDK files, extra assets, or test targets in this host.

See [VALIDATION.md](../../sdk/VALIDATION.md) for recorded checks, known gaps, toolchain versions, and size measurements. They are not promises about every machine or host app.

## 5. Troubleshoot

| Problem | What to do |
|---|---|
| Xcode cannot find `FeedbackSDK` | Keep the repository layout intact. The project must resolve `../../sdk/ios/Package.swift`; open `FeedbackSwiftTest.xcodeproj`, not a different example. |
| No simulator or runtime is available | Install an iOS runtime in Xcode settings, then select an available iOS device. Do not paste an assumed UUID or iPhone model. |
| Terminal uses Command Line Tools rather than full Xcode | Check `xcode-select -p`. In Xcode settings, select the intended Xcode version under **Locations → Command Line Tools** and retry. |
| `simctl boot` says the device is already booted | Skip boot and continue with `bootstatus`, install, and launch using the same UUID. |
| Install cannot find the `.app` | The build must finish successfully. Reuse the same `FEEDBACK_IOS_BUILD` value and the `Debug-iphonesimulator` path, or run through Xcode. |
| Device Hub does not open | Confirm the active Xcode version. Use the Device Hub command for Xcode 27 or `open -a Simulator` for older versions. |
| Shake does nothing | Enable **Open on shake**, foreground the app, then use the shake menu. Wait for the current form to close before invoking another. |
| Submit remains disabled or pending | Enter nonempty text. In Wait for Close mode, pending submission is deliberate; tap Close to cancel. |
| Screenshot is absent | Check the capture switch and whether it was removed. A capture failure or size/deadline limit also falls back to text-only feedback. |
| The simulator is slow or stuck launching | Start with one mobile simulator/emulator at a time, check that its home screen responds, then retry from Xcode. This is separate from the app's intentional Wait for Close mode. |
