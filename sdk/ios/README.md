# FeedbackSDK for iOS

A Swift package that opens a native sheet with a text area, removable automatic screenshot, Submit and Close. Open it from code, or explicitly connect UIKit shake events. Reports include a small diagnostic snapshot.

Use a custom asynchronous submission callback or the built-in HTTP transport. A local callback works without a server. This package does not provision a service or issue API keys. It has no external runtime dependencies, persistent upload queue or automatic submission retries; its packaged resource is the privacy manifest.

## Requirements

- A Mac with Xcode and Swift 5.9 or later.
- An existing iOS app targeting **iOS 15 or later**.
- This SDK folder, including `Package.swift`, `Sources` and its privacy resource. Keep the complete package checkout available for local resolution.
- An installed simulator runtime, or a physical device with signing configured, to run your app.

## 1. Install the package

1. Open **your app's** Xcode project or workspace.
2. Choose **File → Add Package Dependencies… → Add Local…** and select this package's `sdk/ios` folder—the folder containing `Package.swift`.
3. Add the **FeedbackSDK** product to the app target that will present feedback.
4. Build that target. Its Swift files should now accept `import FeedbackSDK`.

The local reference points to this folder; rebuilding picks up its source changes. Only the library target and its resource ship with your app. The development tests and example target are excluded.

## 2. Initialize and retain one client

`FeedbackClient` owns one active draft. Keep it in a retained UI owner; do not create it on every button tap. The client and its callback use `@MainActor`, Swift's main UI execution context.

Add this complete controller to your app target, then present it from your existing navigation or make it your existing scene's root controller:

```swift
import UIKit
import FeedbackSDK

@MainActor
final class FeedbackScreenViewController: UIViewController {
    lazy var feedback = FeedbackClient { report in
        try Task.checkCancellation()
        _ = try report.metadataJSONData()
        // Local acceptance only: this example discards the report.
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let button = UIButton(type: .system)
        button.setTitle("Send feedback", for: .normal)
        button.addTarget(self, action: #selector(openFeedback), for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(button)
        NSLayoutConstraint.activate([
            button.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            button.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
    }

    @objc private func openFeedback() {
        _ = feedback.open(from: self)
    }

    func shutdownFeedback() {
        feedback.destroy()
    }
}
```

An asynchronous callback can suspend while awaiting delivery. Return only after your operation succeeds; throw if it fails. The local handler above accepts and discards metadata without making a network request. Replace its body with your storage or delivery operation when needed. Avoid synchronous network work or large computations on the main actor.

Call `shutdownFeedback()` when this integration is permanently removed. Ordinary form dismissal uses `close()`; do not destroy the client merely because its controller becomes temporarily hidden.

### Optional built-in HTTP delivery

Use this alternative initializer in your retained main-actor owner, inside a throwing function or `do`/`catch` block:

```swift
let delivery = try FeedbackDeliveryConfiguration(
    baseURL: URL(string: "https://your-api.example.com")!,
    projectID: "your-project-uuid",
    formID: "your-form-uuid",
    publishableKey: "your-publishable-project-key"
)
let feedback = FeedbackClient(delivery: delivery)
```

Replace all four placeholders with values issued by a compatible running service. This initializer supplies submission handling instead of a custom callback; retain the client just as above. Use HTTPS in production.

The transport uses `X-Feedback-Key` with `POST /v1/sdk/projects/{projectID}/forms/{formID}/events`. An image first requests an upload ticket at the corresponding `/uploads` endpoint, uploads PNG bytes to the returned storage URL without the API key, then submits metadata and the upload ID. Success requires a receipt matching the report ID; an already-accepted receipt skips duplicate upload.

`requestTimeout` defaults to 30 seconds per request. Custom callbacks have no SDK submission timeout. The publishable key is intended for client distribution; never embed AWS credentials or an admin access token. App bundle identity is report metadata, not proof that a request came from your app.

## 3. Open from UIKit or SwiftUI

For UIKit, call `feedback.open(from: self)` from a visible controller in the foreground window to capture. Results are `.presented`, `.alreadyOpen`, `.destroyed` or `.unavailable(reason)`. Presentation starts immediately; `.presented` does not mean submission completed. Wait for host presentation/dismissal transitions before retrying an unavailable opening.

For SwiftUI, retain the client outside `body` and attach one presentation modifier per client:

```swift
import SwiftUI
import FeedbackSDK

@MainActor
final class FeedbackOwner: ObservableObject {
    let client = FeedbackClient { report in
        try Task.checkCancellation()
        _ = try report.metadataJSONData() // Local acceptance.
    }
}

@MainActor
struct FeedbackScreen: View {
    @StateObject private var feedback = FeedbackOwner()
    @State private var showingFeedback = false

    var body: some View {
        Button("Send feedback") { showingFeedback = true }
            .feedbackSheet(isPresented: $showingFeedback, client: feedback.client)
    }
}
```

Use `FeedbackScreen()` in your app's existing `WindowGroup` or navigation. The modifier anchors presentation to that view's hosting window. Setting the binding to false closes its form; Close, success or presentation refusal resets the binding. Removing the modifier closes the form it owns. A replacement client rebuilds the anchor. The modifier does not install shake handling.

## 4. Configure context, capture and shake

These snippets belong in the retained UIKit controller above.

```swift
try feedback.setContext(["userId": .string("your-internal-id")])
feedback.open(from: self, options: .init(
    context: ["screen": .string("checkout")],
    screenshotEnabled: false
))
```

`setContext` replaces configured context. Per-open context replaces it for that draft; neither operation merges. `JSONValue` supports strings, finite numbers, Booleans, arrays, objects and null. Context is copied at opening, so later changes affect future drafts only. For logout, close the existing draft before clearing identifying values:

```swift
feedback.close()
feedback.clearContext()
```

Capture defaults to enabled. `feedback.setScreenshotEnabled(false)` also removes an active screenshot and prevents a pending capture from being included. Enabling it again does not recapture that draft. A per-open `screenshotEnabled: false` suppresses capture; a per-open setting cannot override a global prohibition.

Shake defaults to disabled and requires **both** `feedback.setShakeEnabled(true)` and an explicit UIKit motion hook. At your existing window-construction point in `SceneDelegate.scene(_:willConnectTo:options:)`, you can use:

```swift
guard let windowScene = scene as? UIWindowScene else { return }
let controller = FeedbackScreenViewController()
controller.feedback.setShakeEnabled(true)
let window = FeedbackShakeWindow(windowScene: windowScene)
window.rootViewController = controller
window.feedbackClient = controller.feedback // Weak; the controller retains it.
self.window = window
window.makeKeyAndVisible()
```

Alternatively, forward from an existing controller that already receives motion events:

```swift
override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
    super.motionEnded(motion, with: event)
    if motion == .motionShake, let window = viewIfLoaded?.window {
        feedback.handleShake(in: window)
    }
}
```

In an existing window subclass, pass `self` to `handleShake(in:)`. Preserve normal forwarding with `super`; another responder must not consume the event first. The SDK never swizzles methods, replaces a live window, steals first-responder focus or uses Core Motion. SwiftUI shake also needs this explicit native host integration. Shake acts only in the foreground, has a two-second cooldown and is ignored while a draft is open.

## 5. Handle reports, retry and cancellation

Inside your submission callback:

```swift
let metadata: Data = try report.metadataJSONData()
let png: Data? = report.screenshot?.data
```

A report contains `id`, UTC `invokedAt`, `trigger`, trimmed `message`, `app`, `sdk`, `device`, copied `context` and an optional screenshot. JSON contains the screenshot's MIME type, width, height and byte size, **never image bytes**. PNG bytes are separate Swift `Data`; there is no temporary image URI.

- Submit requires nonempty text. Editing, Submit and screenshot removal are disabled while delivery is pending; Close remains available.
- Returning accepts and dismisses the draft. Throwing keeps its ID, text and remaining screenshot for manual Retry. A new opening gets a new ID.
- Use `report.id` for deduplication when your handler can repeat an operation; a failed attempt may already have had side effects.
- Close discards the draft and cancels its submission task. Use cancellation-aware async operations and `Task.checkCancellation()`. Cancellation cannot retract accepted server data or forcibly stop a handler that ignores it; late results cannot change a newer draft.
- `close()` keeps the client reusable. `destroy()` releases pending work/context and permanently rejects future openings. `isOpen` and `isDestroyed` expose those states.

## 6. Understand capture, diagnostics and privacy

Capture targets only the selected app window before SDK UI appears. PNGs have a **1440-pixel longest-edge limit**, **8 MiB encoded-size cap** and **soft five-second deadline**. UIKit rendering/encoding cannot be interrupted; late results are discarded. Unsupported surfaces or failed capture leave a usable text-only form. There is no screenshot history or automatic native redaction: disable capture on sensitive screens, and let users remove the preview.

Diagnostics are best-effort snapshots, not continuous monitoring. Unknown/invalid values are omitted. Battery monitoring is restored; one network path monitor stops after its first result or 400 ms. Submit/retry does not resample these values.

| Device fields | Meaning and units |
|---|---|
| `osName`, `osVersion`, `model`, `manufacturer` | OS and generic hardware description; no personal device name. |
| `language`, `locale` | Preferred language and current locale identifier. |
| `viewport` | Window width/height in points, scale, and aspect-derived portrait/landscape. |
| `memoryTotalBytes`, `memoryAvailableAppBytes` | Physical RAM and current app allocation headroom in bytes. Headroom is not free device RAM; do not subtract these to calculate usage. |
| `processorCount`, `lowPowerMode`, `thermalState` | Active core count, Boolean power-saving state, and nominal/fair/serious/critical thermal category. |
| `appearance`, `layoutDirection`, `contentSizeCategory` | Effective host light/dark, ltr/rtl, and UIKit's raw Dynamic Type identifier, such as `UICTContentSizeCategoryL`. |
| `safeAreaInsets` | Top/right/bottom/left in points. |
| `displayWidthPixels`, `displayHeightPixels`, `displayMaxFramesPerSecond` | Native display bounds and maximum frame-rate capability, not measured app FPS. |
| `batteryLevel`, `batteryState` | Charge ratio 0–1; charging/full/unplugged/unknown. |
| `networkType` | wifi/cellular/ethernet/other/none; availability does not prove backend reachability. |
| `networkExpensive`, `networkConstrained`, `networkSupportsIPv4`, `networkSupportsIPv6`, `networkSupportsDNS` | Path hints when connected; constrained means Low Data Mode. |

Simulator readings may describe the host rather than a physical phone. App ID/version/build come from the main bundle unless overridden with `FeedbackConfiguration(appID:appVersion:appBuild:)`.

The SDK requests no camera, photos, microphone, location or motion permission. It collects no persistent device identifier, personal device name, disk space, device uptime, timezone, Wi-Fi identity, IP address, clipboard, logs or intercepted traffic. A receiving server can still observe its connection's source IP.

The included `PrivacyInfo.xcprivacy` declares user content, screenshot and diagnostics, conservatively linked because text/context may identify someone. It declares no tracking or required-reason API. Preserve the resource; your app owns its privacy disclosures and custom context. Reports are submitted only after Submit, but permission-free capture does not make screenshot contents non-sensitive.

## 7. SDK development checks

The package's own Xcode example is an internal XCTest host, not an installation dependency. From this SDK's `sdk/ios` directory:

```sh
open Examples/FeedbackExample/FeedbackExample.xcodeproj
xcodebuild -project Examples/FeedbackExample/FeedbackExample.xcodeproj \
  -scheme FeedbackExample -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /tmp/feedbacksdk-build CODE_SIGNING_ALLOWED=NO build-for-testing
xcrun simctl list devices available
```

Choose an installed simulator's UDID from that list. From the same directory, replace `SIMULATOR_UDID` below and run:

```sh
xcodebuild -project Examples/FeedbackExample/FeedbackExample.xcodeproj \
  -scheme FeedbackExample -destination 'platform=iOS Simulator,id=SIMULATOR_UDID' \
  -derivedDataPath /tmp/feedbacksdk-build CODE_SIGNING_ALLOWED=NO test-without-building
```

The hosted tests cover serialization, delivery, cancellation, diagnostics and presentation lifecycle. Simulator checks do not replace physical shake, accessibility or host-specific protected-surface checks.

## 8. Troubleshoot

| Symptom | Check |
|---|---|
| No such module FeedbackSDK | Select the folder containing `Package.swift`, link the FeedbackSDK product to your app target and check this file's target membership. |
| Opening is unavailable | Wait until the presenter is visible, its scene is foreground active and modal transitions have finished. |
| Shake does nothing | Enable it and forward the correct window's motion events; check for a responder consuming them. |
| Missing screenshot | Check capture settings/removal; rendering, time or size limits can produce text-only feedback. |
| Submission stays pending | Your callback has not returned or thrown. Close remains available; add a timeout to your own delivery if appropriate. |
| HTTP submission fails | Check the running service, project/form/key scope, HTTPS/ATS and connectivity. No automatic retry occurs. |
| Client will not reopen | A destroyed client is terminal; use `close()` for ordinary dismissal. |
