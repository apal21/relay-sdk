# FeedbackSDK for iOS

This Swift package opens a native feedback sheet with a fixed text area, an optional removable screenshot, Submit, and Close. It adds app/device details to the submitted report. You can open it from code or opt into shake activation.

Choose a custom asynchronous submission callback or built-in delivery to a compatible feedback API. The supplied test app accepts reports locally, so you can try the form without a server. Built-in delivery uses URLSession, a publishable project key and private S3 uploads; it requires a deployed service with issued project and form IDs. There is no persistent upload queue. Server implementation is outside this repository.

The library uses system UIKit, SwiftUI, and Network frameworks, with no external runtime dependencies. Its only packaged resource is the privacy manifest; examples and tests do not ship in the library.

## Requirements

- A Mac with Xcode and Swift 5.9 or later.
- An iOS app with deployment target **iOS 15 or later**.
- An installed iOS Simulator runtime, or a physical device with signing configured in Xcode.
- A checkout of this repository for local package installation. Registry publication is outside this MVP.

This guide is for native Swift. The [React Native package](../react-native/README.md) is a separate integration with an iOS 15.1 minimum and New Architecture requirements.

## 1. Try the test app first

From the repository root:

```sh
open test-apps/ios/FeedbackSwiftTest.xcodeproj
```

Select the shared **FeedbackSwiftTest** scheme, choose an installed iPhone simulator, and Run. The project already links this local Swift package. Try successful submission, first-attempt failure and Retry, screenshot removal, and cancellation while the callback is pending.

Xcode 27 displays simulated devices in [Device Hub](https://developer.apple.com/documentation/xcode/device-hub). Older Xcode versions use Simulator. The [test app guide](../../test-apps/ios/README.md) includes build/install commands and explains each control. No backend setup is needed.

## 2. Install in your app

1. Open your own app's `.xcodeproj` or `.xcworkspace` in Xcode.
2. Choose **File → Add Package Dependencies…**, then **Add Local…**. In the file chooser, select this repository's **`sdk/ios` folder**, which contains `Package.swift`. Do not select the repository root or the example project.
3. Add the **FeedbackSDK** product to the app target that will present feedback. In a project with app, extension, and test targets, choose the app target.
4. Check that **FeedbackSDK** appears in that app target's **General → Frameworks, Libraries, and Embedded Content**. Let Xcode manage how the Swift package product is linked.
5. Set the app target's iOS deployment target to 15 or later and build once. A Swift file in this target should now accept `import FeedbackSDK`.

The local package reference points to your checkout. Keep that checkout available; rebuilding your app picks up SDK source edits directly.

## 3. Initialize once with a working local callback

`FeedbackClient` is the object that owns the current feedback draft. Retain one client for the lifetime of your integration, rather than creating one every time a button is tapped.

The client and its callback use `@MainActor`: call them from the main UI context. In the example below, UIKit actions already run there. An asynchronous callback may suspend while waiting for work; avoid synchronous network or large file operations on the main actor.

Create `FeedbackDemoViewController.swift` in your **app target** with this complete controller:

```swift
import UIKit
import FeedbackSDK

@MainActor
final class FeedbackDemoViewController: UIViewController {
    private let output = UITextView()

    lazy var feedback = FeedbackClient { [weak self] report in
        guard let self else { throw CancellationError() }
        try await self.acceptLocally(report)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let button = UIButton(type: .system)
        button.setTitle("Send feedback", for: .normal)
        button.addTarget(self, action: #selector(openFeedback), for: .touchUpInside)
        output.isEditable = false
        output.text = "Submitted report metadata will appear here."
        let stack = UIStackView(arrangedSubviews: [button, output])
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -20)
        ])
    }

    @objc private func openFeedback() {
        _ = feedback.open(from: self)
    }

    private func acceptLocally(_ report: FeedbackReport) async throws {
        try Task.checkCancellation()
        output.text = String(decoding: try report.metadataJSONData(), as: UTF8.self)
        // Returning accepts this report locally and dismisses the feedback sheet.
    }

    func shutdownFeedback() {
        feedback.destroy()
    }
}
```

Present this controller from your existing app UI, or assign it as your UIKit scene's root controller when creating the window. For a complete `AppDelegate`, `SceneDelegate`, and window setup, see [the test app's App.swift](../../test-apps/ios/App.swift). If you already have a controller, you can move the retained client and button action into that controller instead.

This callback deliberately accepts locally and displays JSON. Returning tells the SDK that submission succeeded; throwing tells it to keep the draft for Retry. Keep this initializer for custom delivery, or replace it with the direct-delivery initializer below.

### Direct backend delivery

After the backend has been deployed and an Admin has created a project, form and publishable key, create the configuration inside a throwing function or `do`/`catch` block:

```swift
let delivery = try FeedbackDeliveryConfiguration(
    baseURL: URL(string: "https://your-api.example.com")!,
    projectID: "your-project-uuid",
    formID: "your-form-uuid",
    publishableKey: "your-publishable-project-key"
)
let feedback = FeedbackClient(delivery: delivery)
```

Replace all four example values with the service URL and returned identifiers. Retain this client as in the controller example; do not create it on every tap. The overload takes delivery instead of `onSubmit`, so it sends once through the built-in transport. Opening, context, capture and shake APIs stay the same.

`requestTimeout` defaults to 30 seconds per request and is configurable in `FeedbackDeliveryConfiguration`. The custom-callback initializer has no SDK-imposed submission timeout. An image over 8 MiB produces a message explaining that it can be removed before retrying. See [the shared delivery guide](../README.md#10-configure-direct-delivery) for the upload sequence and public-key limits.

## 4. Open from UIKit or SwiftUI

### UIKit

Call `open(from:)` from a visible `UIViewController` in the foreground window that should be captured. For the controller above, the call is `feedback.open(from: self)`.

The result is `.presented`, `.alreadyOpen`, `.destroyed`, or `.unavailable(reason)`. `.presented` means presentation started; it does not wait for the animation or submission. During a host transition or feedback dismissal, wait for the transition to finish before trying again. The SDK uses the supplied presenter's window instead of choosing a scene globally.

### SwiftUI

Use the supplied `.feedbackSheet(isPresented:client:)` modifier to provide the UIKit presentation context. Keep the client in a retained owner, such as this `@StateObject`, rather than constructing it inside `body`:

```swift
import SwiftUI
import FeedbackSDK

@MainActor
final class FeedbackOwner: ObservableObject {
    let client = FeedbackClient { report in
        try Task.checkCancellation()
        _ = try report.metadataJSONData() // Local acceptance; no network request.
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

Attach one modifier per client. Its anchor finds that view's hosting window, captures it before presenting the same native form, and closes its owned form when removed. Setting the binding to `false` closes feedback. Close, success, or unavailable presentation resets the binding to `false`; replacing the client rebuilds the anchor and closes the form it owned. A view that is not yet attached waits for its host window.

The modifier does not install shake handling. SwiftUI apps that want shake must also provide an explicit UIKit scene/window event hook, as described below.

## 5. Optional context, screenshots, and shake

The following snippets use the retained `feedback` client from the UIKit controller above.

### Custom context

```swift
try feedback.setContext(["userId": .string("your-internal-id")])
```

For one new draft, supply opening options:

```swift
feedback.open(from: self, options: .init(
    context: ["screen": .string("checkout")],
    screenshotEnabled: false
))
```

`setContext` replaces configured context. `FeedbackOpenOptions.context` replaces it for that opening, rather than merging. Values use `JSONValue`: `.string`, `.number`, `.bool`, `.array`, `.object`, or `.null`. Non-finite numbers are rejected. Context is copied when feedback opens, so later changes do not change the active draft. Supply user IDs only when your app intentionally wants to include them.

When the user signs out, close any draft containing that user's context, then clear the values for future openings:

```swift
feedback.close()
feedback.clearContext()
```

### Screenshot capture

```swift
feedback.setScreenshotEnabled(false)
feedback.setScreenshotEnabled(true)
```

Capture is enabled by default. The global setting and per-open `screenshotEnabled` option are independent from shake. A global prohibition cannot be overridden by one opening. Disabling capture also removes an active draft's screenshot; enabling it again does not recapture that draft.

The SDK captures only the selected app window before adding its own UI. PNG output has a maximum 1440-pixel longest edge and an 8 MiB encoded-size cap. Capture failure leaves a usable text-only form. The user can remove the preview before submitting.

Capture has a **soft five-second deadline**: UIKit rendering and PNG encoding are synchronous and cannot be forcibly interrupted. Results that finish after the deadline are discarded. There is no screenshot history or automatic native sensitive-content redaction. Disable capture on sensitive flows; permission-free access does not make the screenshot's contents non-sensitive.

### Shake activation

Shake is disabled by default. Enable it with `feedback.setShakeEnabled(true)` or initialize with `FeedbackConfiguration(shakeEnabled: true)`. You must also forward UIKit motion events.

For a UIKit scene where you create the window, choose `FeedbackShakeWindow` at that existing construction point:

```swift
// Inside SceneDelegate.scene(_:willConnectTo:options:).
guard let windowScene = scene as? UIWindowScene else { return }
let controller = FeedbackDemoViewController()
controller.feedback.setShakeEnabled(true)
let window = FeedbackShakeWindow(windowScene: windowScene)
window.rootViewController = controller
window.feedbackClient = controller.feedback // Weak; the controller retains the client.
self.window = window
window.makeKeyAndVisible()
```

For a controller that already participates in your app's motion-event chain, forward from its existing hook instead:

```swift
override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
    super.motionEnded(motion, with: event)
    if motion == .motionShake, let window = viewIfLoaded?.window {
        feedback.handleShake(in: window)
    }
}
```

In an existing `UIWindow` subclass, pass `self` to `handleShake(in:)`. Keep forwarding normal events with `super`. A responder that consumes shake must forward it; the SDK does not take first-responder ownership, swizzle methods, replace windows at runtime, or use Core Motion. SwiftUI and React Native hosts also need an explicit native hook; a setting alone cannot install one.

Shake acts only in the foreground, has a two-second cooldown, and is ignored while a draft is open. In Xcode 27 Device Hub use **Controls → Shake**; in older Simulator use **Device → Shake Gesture**. See [Apple's Device Hub controls](https://developer.apple.com/documentation/xcode/interacting-with-your-app-in-device-hub).

## 6. Understand submission, retries, and cleanup

`FeedbackReport` is a Swift value containing `id` (a stable UUID), UTC `invokedAt`, `trigger`, trimmed `message`, `app`, `sdk`, `device`, copied `context`, and an optional `FeedbackScreenshot`.

```swift
let metadata: Data = try report.metadataJSONData()
let png: Data? = report.screenshot?.data
```

Use these inside your submission callback, where `report` is available. `metadataJSONData()` returns UTF-8 JSON as `Data`, with **no image bytes**. When a screenshot exists, JSON contains its `mimeType`, `width`, `height` and `byteSize`. The PNG bytes are separate Swift `Data` in `report.screenshot?.data`. Native Swift does not return a temporary image URI; that is specific to the React Native adapter.

1. Opening snapshots context, collects best-effort diagnostics, captures the host window, and presents one form.
2. Submit requires nonempty text. While submitting, the SDK disables editing, Submit, and screenshot removal; Close remains available.
3. Returning from the callback dismisses the form and releases its in-memory draft. Throwing preserves the report ID, text, and remaining screenshot for Retry.
4. A new opening receives a new ID. If your later delivery operation can be repeated, use `report.id` for deduplication; a failed operation may already have had side effects.
5. Close stays available while submitting. It discards the draft and cancels the callback's Swift task. Your callback must cooperate, for example by using cancellation-aware async operations and `Task.checkCancellation()`.

Custom callbacks have no SDK-imposed submission timeout. Built-in delivery uses its configured network timeout. Cancellation cannot retract data already accepted by a server or forcibly stop a custom callback that ignores task cancellation. Late results cannot modify a dismissed or newer draft.

Use `feedback.close()` to discard one draft while keeping the client reusable. Use `feedback.destroy()` only when its owning integration is permanently removed; it releases pending work/context and rejects future opening. Do not destroy the client on every sheet dismissal. The test app calls it when its owning scene disconnects. For the controller above, call `shutdownFeedback()` from that owner's cleanup.

### Diagnostics and privacy

The allowlist is OS name/version, generic device model, manufacturer, window viewport (width and height in points, scale, orientation), preferred language, battery level/state when available, and coarse `networkType`. Screenshot dimensions are pixels. App identity/version/build comes from the app bundle unless overridden in `FeedbackConfiguration(appID:appVersion:appBuild:)`. The bundle ID is metadata, not authentication.

Battery monitoring is restored to its prior state. Network sampling uses one path monitor with a 400 ms deadline, then cancels it; a path is not a guarantee that an internet service is reachable. Invocation details are best effort and unavailable values are omitted.

Device metadata excludes user-assigned device names, persistent device IDs, location, IP addresses, Wi-Fi names, URLs, timezone, clipboard contents and logs. The SDK does not intercept traffic or include analytics, and it submits reports only after the user presses Submit. It requests no camera, photo library, microphone, location or motion permission. A receiving HTTP service can observe the connection's source IP; this is separate from SDK device diagnostics.

`PrivacyInfo.xcprivacy` describes the user content, screenshot, and diagnostic payload enabled by this SDK, conservatively marked linked because text/context may identify a person. This implementation declares no tracking or required-reason API. Your app still owns its privacy disclosures, identifying custom context, and any future delivery behavior.

## 7. Verification and troubleshooting

Use the [test app guide](../../test-apps/ios/README.md) for manual flows. The separate [SDK example project](Examples/FeedbackExample/FeedbackExample.xcodeproj) also contains UIKit/SwiftUI integration and hosted lifecycle tests. Those development files are outside the library target. Recorded test coverage, toolchain versions, known gaps, and measured app-size deltas are in [VALIDATION.md](../VALIDATION.md).

| Problem | Check |
|---|---|
| `No such module 'FeedbackSDK'` | Add the **`sdk/ios` folder** as a local package, link its **FeedbackSDK product to your app target**, and check that this Swift file belongs to that target. |
| No simulator appears | Install an iOS runtime in Xcode settings, then select a device in Device Hub or older Simulator. Avoid assuming a particular iPhone model is installed. |
| `open` returns `.unavailable` | Open after the controller is visible in its foreground window, and after presentation/dismissal transitions finish. |
| Shake does nothing | Enable it **and** add one explicit motion hook. Check the correct window/client and whether another responder consumes the event. |
| Screenshot is absent | Capture may be disabled, removed, unsupported by the window content, or over its size/time limit. Text feedback still works. |
| Submit stays pending | The callback has not returned or thrown. In the test app's Wait for Close mode this is intentional; choose Close. |
| Client cannot reopen | A destroyed client is terminal. Retain a reusable client and call `close()` for ordinary draft dismissal. |
