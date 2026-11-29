# iOS FeedbackSDK: agent guide

Use this guide to integrate the existing SDK into an iOS app. Read the app's own instructions and [README.md](README.md) first. Reuse its UI owner and navigation; do not build another feedback screen or transport.

## Install and initialize

1. Use Swift 5.9+ and iOS 15+. Add the local package containing `Package.swift` to the app target and link `FeedbackSDK`. It is not published to a registry.
2. Import `FeedbackSDK`. Create and retain one `FeedbackClient` in an existing app/UI owner, not on each button tap. Client operations run on `@MainActor`.
3. Choose exactly one submission mode. Production uses the service values below; replace every placeholder with supplied values. Do not invent an API, account or key.

```swift
let service = try FeedbackDeliveryConfiguration(
    baseURL: URL(string: "https://your-api.example.com")!,
    projectID: "your-project-uuid",
    triggerID: "your-trigger-uuid",
    publishableKey: "your-publishable-project-key"
)
let client = FeedbackClient(delivery: service)
```

For an explicitly local integration, use `FeedbackClient { report in ... }` with an `async throws` handler instead. To combine that handler with backend settings, supply `remoteConfiguration: service`; do not also use `delivery`. Callback-only local mode always uses the fixed form.

## Invoke the configured trigger

From an existing async action on the main actor:

```swift
let result = try await client.invoke(["screen": "help"], from: presenter)
```

`presenter` must be a visible controller in a foreground window for a form. `invoke(error)` may omit it for an event; then there is no screenshot or window-specific diagnostic data. Catch errors in the host UI. `invoke` awaits initial configuration; `open(from:)` is form-only and needs `refreshConfiguration()` first.

- `result.status == .presented` means the form opened, not that it was submitted. `.alreadyOpen` keeps the original draft/data. `.submitted` confirms event acceptance and includes `reportID`.
- The form stays a text area, optional removable screenshot, Submit and Close. Do not add dynamic fields or automatic error/crash interception.
- Pass strings, errors and objects directly to `invoke`; the SDK creates bounded JSON-safe `data`, including circular-reference markers. Swift errors expose NSError details, not an invented throw-site stack. Use a small dictionary for precise fields; Objective-C collections/custom mirrors may receive summaries.
- Context is separate typed JSON: `setContext`, `clearContext`, or invocation options. Per-invocation context replaces the configured context. On logout, `close()` before `clearContext()`.

## Backend configuration

One client has one `triggerID`. Built-in delivery fetches settings with GET and submits with POST at the same URL:

```text
/v1/sdk/projects/{projectId}/triggers/{triggerId}
```

Both requests use `X-Feedback-Key`. A compatible GET response is:

```json
{
  "schemaVersion": 1,
  "type": "form",
  "enabled": true,
  "screenshotEnabled": true,
  "shakeEnabled": false,
  "shortcut": null
}
```

`type: "form"` presents feedback; `type: "event"` submits without UI. The backend controls enabled state, screenshots and optional form shake. Do not replace `triggerID` with `formID` or add `/configuration` or `/events` suffixes. The SDK handles `/uploads`, binary upload and the matching acceptance receipt. Refresh explicitly for later settings; there is no polling or persistent cache. A publishable key identifies submission scope, not app authenticity; never embed server credentials.

## Privacy, cancellation and cleanup

- Host `setScreenshotEnabled(false)` or invocation `screenshotEnabled: false` can restrict capture; neither can override backend disabling. Native screenshots are not automatically redacted. Event screenshots have no preview or user Submit step.
- Optional iOS shake needs explicit `motionEnded` forwarding through `FeedbackShakeWindow` or the existing responder. Preserve `super`; do not swizzle, replace a live window or take first-responder ownership. SwiftUI's `feedbackSheet` helper presents form triggers only; use the README for anchoring and shake setup.
- A custom handler must finish its async work before returning; throw on failure and observe Task cancellation. Form failure retains the draft/ID. Event delivery failure exposes `FeedbackInvocationError.reportID`; an explicit retry can pass `.init(reportID: failure.reportID)` with the original input. There is no automatic retry or queue.
- Images are `Data`; `metadataJSONData()` omits binary bytes. `close()` cancels current work and keeps the client reusable. `destroy()` permanently retires it; call that only when its owner is permanently removed.
- Preserve `PrivacyInfo.xcprivacy`. Do not add permissions, identifiers, new diagnostic collection, libraries, assets or tracking. Keep host privacy disclosures accurate for supplied data and screenshots.

## Verify an integration or SDK change

Build the host app and check form presentation, image removal, failure/retry, Close during submission and the configured event path. Do not claim live delivery without testing a compatible service.

For SDK source changes, work in `Sources/FeedbackSDK`; the client/models, delivery, payload and UIKit files are separate. Keep public behavior and README examples aligned. From this SDK checkout on a Mac, select an available simulator using `xcrun simctl list devices available`, replace `SIMULATOR_UDID`, then run:

```sh
xcodebuild -project Examples/FeedbackExample/FeedbackExample.xcodeproj \
  -scheme FeedbackExample -destination 'platform=iOS Simulator,id=SIMULATOR_UDID' \
  -derivedDataPath /tmp/feedbacksdk-check CODE_SIGNING_ALLOWED=NO test
```

Run checks affected by the change; report unavailable device/tool checks. Documentation-only changes need link/example checks, not a full native rebuild. Keep licensing unchanged and do not publish unless requested.
