# Native iOS test app

A small UIKit host for the local Swift package. The app owns its JSON/error controls and status; Relay displays no UI. Requires macOS, Xcode with Swift 5.9+ and an iOS 15+ simulator runtime. Replay also needs an available H.264 encoder. No npm or CocoaPods step is needed. Use synthetic data and start the [local endpoint](../server/README.md) first.

## 1. Run with Xcode

From the repository root:

```sh
open test-apps/ios/RelaySwiftTest.xcodeproj
```

Select the **RelaySwiftTest** scheme and an installed iOS simulator, then Run. The project uses `Package.swift` at the repository root (`../..`) and links **RelaySDK** and the optional **RelayReplay** product automatically. Install a runtime through Xcode Settings if no destination exists. Physical devices require their own signing/network setup.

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

Send the multipart sample and inspect its attachment size/hash. Use `fail-once`, `wait` and, with replay off, `upload-fail`. SDK options are local; there are no settings requests. Retry retains original data/destination/ID; the screenshot switch allows an explicit retry without an image. Cancel stops the running Task. Destroy permanently retires that client; Connect replaces it.

Enable Record local replay, choose auto or fixed 1–10 FPS, then Connect. Move or scroll before Send. The recorder keeps at most 10 seconds and replaces PNG capture. Video uploads after the event receipt. Inspect its state separately: the fixture reports pending/ready/omitted, and failed media requests can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Clear history and Destroy recorder test separate cleanup paths. Data sends remain usable if replay is unavailable or destroyed.

All form fields on this screen belong to the app. Relay does not add a modal, image preview or motion forwarding. NSError diagnostics have no original throw-site stack. Follow [TESTING.md](../TESTING.md) for expected results.

## 4. Run UI checks

With the local endpoint running, from this folder and with the variables above:

```sh
xcodebuild -project RelaySwiftTest.xcodeproj -scheme RelaySwiftTest \
  -destination "platform=iOS Simulator,id=$RELAY_IOS_SIM" \
  -derivedDataPath "$RELAY_IOS_BUILD" -jobs 2 \
  -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- test
```

These checks use app-owned controls for JSON/PNG acceptance, errors/cycles, local capture restrictions, retry, upload failure, replay and cancellation/destruction. The current revision has compilation checks only; these UI/replay checks have not been executed. See [verification](../../sdk/VALIDATION.md).

## Update and troubleshoot

Edit [App.swift](App.swift) for host changes and `../../sdk/ios` for SDK changes, then rebuild/reinstall. Do not copy SDK sources into the app.

If Xcode cannot resolve the package, preserve the repository layout. If build tools point to Command Line Tools, select full Xcode under Settings → Locations. If an app cannot contact localhost, start the endpoint and confirm its port. Physical phones do not use your computer's localhost.
