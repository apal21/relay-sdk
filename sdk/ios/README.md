# FeedbackSDK for iOS

A Swift package driven by one backend trigger per client. A `form` trigger opens a text area, removable screenshot, Submit and Close; an `event` trigger sends supplied data without UI. Reports include a small diagnostic snapshot. Forms also support explicitly forwarded UIKit shake events.

Production setup uses the built-in HTTP transport to fetch backend settings and submit reports. An explicit local callback mode works without a server. This package does not provision a service or issue API keys. It has no external runtime dependencies, persistent upload queue or automatic submission retries; its packaged resource is the privacy manifest.

For agent-assisted integration, explicitly point your coding agent to [AGENTS.md](AGENTS.md). Instructions inside an SDK may not be discovered automatically from your app's working folder.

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
    private(set) var feedback: FeedbackClient?
    private let button = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        button.setTitle("Send feedback", for: .normal)
        button.addTarget(self, action: #selector(openFeedback), for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(button)
        NSLayoutConstraint.activate([
            button.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            button.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        do {
            let service = try FeedbackDeliveryConfiguration(
                baseURL: URL(string: "https://your-api.example.com")!,
                projectID: "your-project-uuid",
                triggerID: "your-trigger-uuid",
                publishableKey: "your-publishable-project-key"
            )
            feedback = FeedbackClient(delivery: service)
        } catch {
            button.setTitle("Check feedback service settings", for: .normal)
        }
    }

    @objc private func openFeedback() {
        guard let feedback else { return }
        Task {
            do {
                _ = try await feedback.invoke(["source": "feedback-button"], from: self)
            } catch {
                button.setTitle("Feedback unavailable. Tap to retry.", for: .normal)
            }
        }
    }

    func shutdownFeedback() {
        feedback?.destroy()
    }
}
```

Replace the four service placeholders. Construction starts configuration loading; `invoke` awaits it without blocking the main actor. With backend `type: "form"`, the button presents the form. With `type: "event"`, it submits supplied data without UI. Explicitly call `refreshConfiguration()` when you want to fetch later backend changes.

Call `shutdownFeedback()` when this integration is permanently removed. Ordinary form dismissal uses `close()`; do not destroy the client merely because its controller becomes temporarily hidden.

### Backend configuration and delivery

The service must return settings from:

```http
GET /v1/sdk/projects/{projectId}/triggers/{triggerId}
X-Feedback-Key: your-publishable-project-key
```

```json
{
  "schemaVersion": 1,
  "type": "form",
  "enabled": true,
  "screenshotEnabled": true,
  "shakeEnabled": true,
  "shortcut": null
}
```

`type` must be `form` or `event`; the three booleans are required. `shortcut` is for web. Events ignore shake/shortcut, but their capture follows `screenshotEnabled`. Until valid settings arrive, `invoke` waits and the form-only `open` returns `.unavailable`; shake/capture stay inactive. Invalid types/settings/versions throw from `refreshConfiguration()`. Concurrent refreshes share one request.

Settings stay in memory until refresh or destruction, with no polling or disk cache. A failed refresh preserves the last valid settings. Disabling or changing type cancels active work; capture disabling removes the active image. Backend changes are not pushed instantly. Use HTTPS in production.

POST report JSON to **the exact GET URL**, with `Content-Type: application/json` and `X-Feedback-Key`. An image first requests a ticket at that URL's `/uploads` child, uploads PNG bytes to the returned storage URL without the key, then POSTs metadata and `uploadId` to the trigger URL. Success requires `{ receipt: { eventId, reportId, receivedAt } }` with the matching report ID; an already-accepted receipt skips duplicate upload. The service must deduplicate retries. There are no `/configuration` or `/events` suffixes; the old `formID` initializer is removed.

`requestTimeout` defaults to 30 seconds per request. Custom callbacks have no SDK submission timeout. The publishable key is intended for client distribution; never embed AWS credentials or an admin access token. App bundle identity is report metadata, not proof that a request came from your app.

## 3. Open from UIKit or SwiftUI

Call `try await feedback.invoke(data, from: self)` from a visible controller. Its result has `.status` of `.presented`, `.alreadyOpen` or `.submitted`; only `.submitted` confirms acceptance and includes `reportID`. Forms return after presentation, before the user submits. Another call keeps an open form's original data/options; a second in-progress event call fails as busy. Wait for host transitions before presenting again.

`feedback.open(from: self)` remains a form-only convenience after configuration has loaded. Its existing results are `.presented`, `.alreadyOpen`, `.destroyed` and `.unavailable(reason)`; an event trigger is unavailable through this method.

### Send strings, objects or errors

In your own error handler, use `try await feedback.invoke(error, from: self)`. With backend `type: "event"`, this sends without UI and waits for acceptance. The presenter is optional for events: `try await feedback.invoke(error)` sends without a screenshot or window-specific diagnostics. No automatic error handler or crash capture is installed.

Input becomes `report.data` with `type`, JSON-safe `value` and `truncated`. Scalars, Swift arrays/sets/dictionaries and stored fields exposed by standard reflection are supported. NSError adds domain, code, description and userInfo, including underlying errors. Swift does not automatically preserve an original throw-site stack. Arbitrary Objective-C collections and custom mirrors receive a type summary. Ordinary computed getters, custom descriptions and custom mirrors are skipped; native error descriptions may execute host code. Pass a small dictionary for exact control.

Circular/shared object identities use `$ref` paths; special values use `$type` markers. Binary data records byte length only. Limits are 8 nested levels, 500 nodes, 50 entries per container, 8 KiB strings and a 32 KiB encoded envelope, with a soft 25 ms traversal budget. Native synchronous/error code cannot be preempted. Larger content sets `truncated: true`. Common credential keys are redacted, but secrets inside strings/stacks are not detected. Context keeps its separate typed-JSON rules.

An event delivery failure throws `FeedbackInvocationError` with `reportID`. Save the original input and that ID; explicitly retry with `.init(reportID: failure.reportID)` in invocation options. No event draft or automatic retry is retained. `close()`, `destroy()` or caller Task cancellation cancels pending work cooperatively. Event screenshots require backend permission and a live presenter; local/global capture disabling still wins. There is no preview or user Submit step for an event.

For SwiftUI, pass an already configured, retained client from your app owner. Attach one presentation modifier per client:

```swift
import SwiftUI
import FeedbackSDK

@MainActor
struct FeedbackScreen: View {
    let client: FeedbackClient
    @State private var showingFeedback = false

    var body: some View {
        Button("Send feedback") { showingFeedback = true }
            .feedbackSheet(isPresented: $showingFeedback, client: client)
    }
}
```

Use `FeedbackScreen(client: yourClient)` for a **form trigger**, after `try await yourClient.refreshConfiguration()` in your app owner. The modifier anchors presentation to that view's hosting window. Setting the binding to false closes its form; Close, success or refusal resets the binding. Removing the modifier closes the form it owns. A replacement client rebuilds the anchor. The modifier does not install shake handling or attach arbitrary input. Use `invoke` from a UIKit presenter to attach form data; a SwiftUI owner can call `invoke(error)` without a presenter for an event without an image.

## 4. Configure context, capture and shake

These snippets belong in a method of the retained UIKit controller above, after `guard let feedback else { return }`.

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

The backend controls capture. `feedback.setScreenshotEnabled(false)` is an additional host privacy restriction: it removes an active image and prevents pending capture inclusion. Enabling at the host only permits the backend's choice and never recaptures a draft. A per-open `screenshotEnabled: false` also suppresses capture. Neither can override a backend prohibition.

The backend's `shakeEnabled` controls shake. iOS still needs a UIKit motion hook; backend settings cannot install a responder. Do not manually enable shake during connected setup. At your existing window-construction point in `SceneDelegate.scene(_:willConnectTo:options:)`, use:

```swift
guard let windowScene = scene as? UIWindowScene else { return }
let controller = FeedbackScreenViewController()
let window = FeedbackShakeWindow(windowScene: windowScene)
window.rootViewController = controller
self.window = window
window.makeKeyAndVisible()
window.feedbackClient = controller.feedback // Weak; viewDidLoad has created the retained client.
```

Alternatively, forward from an existing controller that already receives motion events:

```swift
override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
    super.motionEnded(motion, with: event)
    if motion == .motionShake, let window = viewIfLoaded?.window {
        feedback?.handleShake(in: window)
    }
}
```

In an existing window subclass, pass `self` to `handleShake(in:)`. Preserve normal forwarding with `super`; another responder must not consume the event first. The SDK never swizzles methods, replaces a live window, steals first-responder focus or uses Core Motion. SwiftUI shake also needs this explicit native host integration. Shake acts only in the foreground, has a two-second cooldown and is ignored while a draft is open.

## 5. Handle reports, retry and cancellation

For backend-free development, use the callback initializer instead of `delivery`:

```swift
let feedback = FeedbackClient { report in
    try Task.checkCancellation()
    _ = try report.metadataJSONData() // Accepted locally; nothing is uploaded.
}
```

This local mode always uses the fixed form and defaults to capture on/shake off. Use local configuration/setters to change those defaults. To combine a custom callback with backend settings, pass `remoteConfiguration: service`, where `service` uses the four service values above. `invoke` awaits initial settings; `open` requires `refreshConfiguration()` first. In connected mode, `setShakeEnabled(false)` suppresses shake locally and `true` only restores the backend's choice.

Inside your submission callback:

```swift
let metadata: Data = try report.metadataJSONData()
let png: Data? = report.screenshot?.data
```

A report contains `type` (`.form`/`.event`), `id`, UTC `invokedAt`, invocation method `trigger`, `message`, `app`, `sdk`, `device`, copied `context`, optional normalized `data` and an optional screenshot. Event text is empty; form text must be nonempty. The configured `triggerID` identifies the backend route. JSON contains screenshot MIME type, dimensions and byte size, **never image bytes**. PNG bytes are separate Swift `Data`; there is no temporary URI.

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

The included `PrivacyInfo.xcprivacy` declares user content, screenshot and diagnostics, conservatively linked because text/context may identify someone. It declares no tracking or required-reason API. Preserve the resource; your app owns its disclosures and supplied data. Delivery starts after form Submit or explicit event invocation. Permission-free capture does not make screenshot contents non-sensitive.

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
| Shake does nothing | Check backend `shakeEnabled` and forward the correct window's motion events; check for a responder consuming them. |
| Configuration is unavailable | Verify the GET route, project key and supported response; await `refreshConfiguration()` before opening. |
| Missing screenshot | Check capture settings/removal; rendering, time or size limits can produce text-only feedback. |
| Submission stays pending | Your callback has not returned or thrown. Close remains available; add a timeout to your own delivery if appropriate. |
| HTTP submission fails | Check the running service, project/trigger/key scope, HTTPS/ATS and connectivity. No automatic retry occurs. |
| Client will not reopen | A destroyed client is terminal; use `close()` for ordinary dismissal. |
