# Native iOS test app

A small UIKit host for the local Swift package. The app owns its JSON/error controls and status; Relay displays no UI. Requires macOS, Xcode and an iOS 15+ simulator runtime. No npm or CocoaPods step is needed. Use synthetic data and start the [local endpoint](../server/README.md) first.

## 1. Run with Xcode

From the repository root:

```sh
open test-apps/ios/RelaySwiftTest.xcodeproj
```

Select the **RelaySwiftTest** scheme and an installed iOS simulator, then Run. The project resolves `../../sdk/ios` and links **RelaySDK** automatically. Install a runtime through Xcode Settings if no destination exists. Physical devices require their own signing/network setup.

## 2. Run from Terminal

From this app folder:

```sh
cd "/path/to/relay-sdk/test-apps/ios"
xcrun simctl list devices available
RELAY_IOS_SIM='YOUR-INSTALLED-SIMULATOR-UUID'
RELAY_IOS_BUILD="${TMPDIR:-/tmp}/relay-swift-test-build"
xcodebuild -project RelaySwiftTest.xcodeproj -scheme RelaySwiftTest \
  -destination "platform=iOS Simulator,id=$RELAY_IOS_SIM" \
  -derivedDataPath "$RELAY_IOS_BUILD" -jobs 2 CODE_SIGNING_ALLOWED=NO build
```

Replace the UUID with one from the list and keep these variables in the same Terminal. If the chosen simulator is Shutdown, boot it:

```sh
xcrun simctl boot "$RELAY_IOS_SIM"
```

Skip boot if already Booted. Wait, install and launch:

```sh
xcrun simctl bootstatus "$RELAY_IOS_SIM" -b
xcrun simctl install "$RELAY_IOS_SIM" \
  "$RELAY_IOS_BUILD/Build/Products/Debug-iphonesimulator/RelaySwiftTest.app"
xcrun simctl launch "$RELAY_IOS_SIM" dev.relay.test.swift
```

Open Xcode's Device Hub (Xcode 27) or Simulator to see the device. Keep Android shut down while using it.

## 3. Test sends

The app defaults to `http://localhost:8787`, team `local-team` and key `pk_local_test`. Connect creates a client bound to the selected relay without a network request. Switching relay replaces it and clears old retries. Send JSON to `contact`; Error/circular-object controls use the same `send(data:)` call. Screenshot and sample-context switches affect sends, and accepted metadata is available at [/_test/submissions](http://localhost:8787/_test/submissions).

Send the multipart sample and inspect its attachment size/hash. Use `small-files` and `uploads-disabled` for file policy, then `no-screenshot`, `disabled`, `invalid-config`, `fail-once`, `wait` and `upload-fail`. Retry retains original data/destination/ID; the screenshot switch allows an explicit retry without an image. Cancel stops the running Task. Destroy permanently retires that client; Connect replaces it.

All form fields on this screen belong to the app. Relay does not add a modal, image preview or motion forwarding. NSError diagnostics have no original throw-site stack. Follow [TESTING.md](../TESTING.md) for expected results.

## 4. Run UI checks

With the local endpoint running, from this folder and with the variables above:

```sh
xcodebuild -project RelaySwiftTest.xcodeproj -scheme RelaySwiftTest \
  -destination "platform=iOS Simulator,id=$RELAY_IOS_SIM" \
  -derivedDataPath "$RELAY_IOS_BUILD" -jobs 2 \
  -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- test
```

These checks use the app-owned controls for JSON/image acceptance, errors/cycles, backend/host restrictions, malformed/disabled configuration, retry, upload failure and cancellation/destruction. See [verification](../../sdk/VALIDATION.md).

## Update and troubleshoot

Edit [App.swift](App.swift) for host changes and `../../sdk/ios` for SDK changes, then rebuild/reinstall. Do not copy SDK sources into the app.

If Xcode cannot resolve the package, preserve the repository layout. If build tools point to Command Line Tools, select full Xcode under Settings → Locations. If an app cannot contact localhost, start the endpoint and confirm its port. Physical phones do not use your computer's localhost.
