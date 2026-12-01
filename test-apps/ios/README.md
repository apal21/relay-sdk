# Native iOS test app

A small UIKit host for the public Swift package, pinned to version `0.1.1` from [relay-sdk-swift](https://github.com/apal21/relay-sdk-swift). The app owns its JSON/error controls and status; Relay displays no UI. Requires macOS, Xcode with Swift 5.9+ and an iOS 15+ simulator runtime. Replay also needs an available H.264 encoder. No npm or CocoaPods step is needed. Use synthetic data. Start the [local endpoint](../server/README.md) for delivery tests; local video preview does not require it.

This app tests the released package; edits under `sdk/ios` do not change it. For your own app, follow the [iOS SDK installation guide](../../sdk/ios/README.md#1-install). To test the published React Native package on iOS, use the [Expo app](../expo/README.md).

## 1. Run with Xcode

From the repository root:

```sh
open test-apps/ios/RelaySwiftTest.xcodeproj
```

Select the **RelaySwiftTest** scheme and an installed iOS simulator, then Run. Xcode resolves the public GitHub package at exactly `0.1.1` and links **RelaySDK** and **RelayReplay** automatically. The committed `Package.resolved` records the release commit. The first resolution needs an internet connection; no GitHub login is required. Install a runtime through Xcode Settings if no destination exists. Physical devices require their own signing/network setup.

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

The app defaults to `http://localhost:8787`, team `local-team` and key `pk_local_test`. Connect creates a client bound to the selected relay without a network request. Switching relay replaces it and clears old retries. Send JSON to `contact`; Error/circular-object controls use the same `send(data:)` call. Screenshot and sample-context switches affect sends.

The screen shows the latest five collected JSON records and delivery status/receipt separately. Send also displays the actual captured PNG in the app's image view, from the observer's separate Data argument. With replay enabled, a new Send starts local video preparation from current history without waiting for acceptance; same-ID retries keep the original video preview. No extra capture or server echo is needed. JSON remains binary/URI-free. Media survives delivery failure, and capture failure/absence shows unavailable. All send paths, including Retry, use the observer.

Send the multipart sample and inspect its local file descriptors (name, MIME type and byte size). Use `fail-once`, `wait` and, with replay off, `upload-fail`. SDK options are local; there are no settings requests. Retry retains original data/destination/ID; the screenshot switch allows an explicit retry without an image. Cancel stops the running Task. Destroy permanently retires that client; Connect replaces it.

Enable Record local replay, choose auto or fixed 1–10 FPS, then Connect. Move or scroll before Send. The recorder keeps at most 10 seconds and replaces PNG capture. Video uploads after the event receipt. Inspect its state separately: the fixture reports pending/ready/omitted, and failed media requests can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Clear history and Destroy recorder test separate cleanup paths. Data sends remain usable if replay is unavailable or destroyed.

The Auto/Fixed · N FPS readout refreshes about once per foreground second and shows unavailable when recording is inactive. It reports the selected capture target, not measured encoded/delivered FPS, and is not uploaded.

Use Preview recording after a few seconds of activity to play a local clip without Send; a new replay Send also starts this local preview automatically. It works without the Relay endpoint: no event, receipt or media download is involved. Missing history/unsupported encoding/busy resources show an omission. The app copies the borrowed SDK clip into its own cache before releasing it, and removes the previous copy when playback is replaced or cleared. Battery displays the percentage from the latest collected snapshot, or Unavailable on devices/simulators without a reading.

All form fields on this screen belong to the app. Relay does not add a modal, image preview or motion forwarding. NSError diagnostics have no original throw-site stack. Follow [TESTING.md](../TESTING.md) for expected results.

## 4. Run UI checks

With the local endpoint running, from this folder and with the variables above:

```sh
xcodebuild -project RelaySwiftTest.xcodeproj -scheme RelaySwiftTest \
  -destination "platform=iOS Simulator,id=$RELAY_IOS_SIM" \
  -derivedDataPath "$RELAY_IOS_BUILD" -jobs 2 \
  -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- test
```

All sixteen UI tests passed in one clean run against the GitHub `0.1.1` package on iPhone 17 Pro Simulator, iOS 26.5, using Xcode 27.2. They cover JSON/PNG acceptance, errors/cycles, multipart files, local restrictions, retry, upload failure, cancellation, recorder cleanup and actual offline video playback. Local and accepted submissions assert SDK version `0.1.1`. The endpoint also accepted a completed MP4 upload. See [verification](../../sdk/VALIDATION.md) for sizes, hashes and limits; physical devices and performance were not tested in this pass.

## Update and troubleshoot

Edit [App.swift](App.swift) for host changes, then rebuild/reinstall. The SDK stays pinned to the released GitHub package; local SDK edits are not used. To test SDK source changes, use `sdk/ios/Examples/RelayExample` as described in the [SDK contributor guide](../../sdk/ios/README.md#contributor-development). Do not copy SDK sources into this app.

If Xcode cannot resolve the package, check internet access to the public GitHub URL and use **File → Packages → Resolve Package Versions**. Keep the exact version and committed lockfile; remove any local package override before testing the release. If build tools point to Command Line Tools, select full Xcode under Settings → Locations. For a generic delivery failure, start the fixture and open [its health check](http://localhost:8787/health), then confirm the app URL uses port 8787. The separate backend on port 8000 uses a different contract. The local preview can still show collected data when delivery fails. Physical phones do not use your computer's localhost.

Optional remote debugging: open [accepted records](http://localhost:8787/_test/submissions) manually. The app does not fetch these records.
