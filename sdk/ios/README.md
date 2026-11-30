# Relay for iOS

A Swift package that sends JSON or diagnostics without presenting UI. Your app owns its forms, error handling and success/error messages. Core and optional replay target iOS 15+ and Swift 5.9+; build with Xcode. Replay needs an available H.264 encoder and omits video when encoding is unavailable. There is no external runtime dependency.

## Before you start

You need a compatible API URL, team ID, relay ID and publishable key. The default URL is `https://api.feedbackrelay.app`; this repository does not deploy that production backend or create credentials. Set `baseURL` for another compatible service.

A client always sends to its configured team/relay. Reuse it for repeated sends; create another client for another destination. Up to four sends can run at once per client.

## 1. Install

The planned Swift distribution repository is `https://github.com/apal21/relay-sdk-swift`. After its first release, add that URL through Xcode's **File → Add Package Dependencies…**, select the released version, and add **RelaySDK** to your target. Add **RelayReplay** only for video recording. The distribution repository is generated from this source package; do not edit its copies directly.

That release is not available yet. Install the source package locally from a checkout:

```sh
git clone https://github.com/apal21/relay-sdk.git
```

Private repositories require a GitHub account with access.

1. In your app's Xcode project, choose **File → Add Package Dependencies… → Add Local…**.
2. Select the checkout's `sdk/ios` folder, which contains `Package.swift`.
3. Add **RelaySDK** to your app target. Add **RelayReplay** too only for video recording.
4. Build your app. Its Swift files can now `import RelaySDK`.

For a host Swift package, add `.package(path: "../relay-sdk/sdk/ios")` to its package dependencies and `.product(name: "RelaySDK", package: "ios")` to its target dependencies. Adjust the relative path for your folders; add the `RelayReplay` product to the target only if needed.

Keep the complete source/resource folders, including each selected product's `PrivacyInfo.xcprivacy`, and rebuild after editing source. The `relay-sdk` source repository root is not a Swift package and cannot be added directly by URL. Only the selected library products and required privacy resources ship in your app; tests and examples are excluded.

## 2. Create a client

Use `@MainActor` so client operations run on the main UI thread. Put the client in an existing app or screen object; do not create it for each button tap.

```swift
import UIKit
import RelaySDK

@MainActor
final class ReportSender {
    private let relay: RelayClient

    init() throws {
        let configuration = try RelayConfiguration(
            teamID: "your-team-id",
            relayID: "your-relay-id",
            publishableKey: "your-publishable-key"
        )
        relay = RelayClient(configuration: configuration)
    }

    func sendMessage(_ message: String, window: UIWindow?) async throws -> RelayReceipt {
        try await relay.send(
            data: .object(["message": .string(message), "rating": .number(3)]),
            from: window
        )
    }

    func reportError(_ error: Error, window: UIWindow?) async throws -> RelayReceipt {
        try await relay.send(
            data: error, from: window
        )
    }

    func shutdown() { relay.destroy() }
}
```

Create and keep one `ReportSender` in your screen or app. Handle its throwing initializer once, then call its methods from your button/error handlers with `try await` inside a Task. Catch failures and update your UI. The receipt has `id`, `submissionID` and `receivedAt`.

App identity/version/build default to the host bundle and can be overridden with `appID`, `appVersion`, `appBuild`. Initial `context` and `screenshotEnabled` are configurable. `requestTimeout` defaults to 30 seconds and must be positive and finite. No request occurs until a send starts.

## 3. Send errors and custom objects

`send(data:)` accepts Any? and typed JSONValue. nil/Optional.none becomes JSON null, and Optional.some preserves its JSON value. Ordinary JSON with finite numbers stays exact; Errors/circular/native objects become size-limited diagnostic JSON. Explicit JSONValue supports `.string`, `.number(Double)`, `.bool`, `.null`, `.array`, `.object`; invalid/oversized/deep JSONValue fails rather than truncating.

Pass an Error, dictionary, string or stored Swift fields directly to `send(data:)`:

```swift
let details: [String: Any] = ["screen": "Checkout", "itemCount": 2]
let receipt = try await relay.send(
    data: details
)
```

Place later send examples inside an async method of this owner, where `relay` is available. Missing `from` means no screenshot/window readings. Reference cycles are safe in diagnostic input. NSError adds domain/code/description/userInfo/underlying errors; no original throw-site stack is available. Computed properties/custom mirrors are skipped; use a dictionary to select precise fields. Do not stringify an Error before passing it. Keep application recovery separate from a failure to send it.

## 4. Send multipart fields and files

Use RelayFormData to upload actual binary contents, rather than a diagnostic summary:

```swift
var form = RelayFormData()
form.append("tag", value: "one")
form.append("tag", value: "two")
form.append("attachment", data: Data("Example notes".utf8), filename: "note.txt", mimeType: "text/plain")
let receipt = try await relay.send(data: form)
```

These append calls do not throw; validation/read failures return through the send error. For an existing local file, use `form.append("attachment", file: localURL, mimeType: "text/plain")`; an optional `filename:` overrides its name. Keep it readable and unchanged until send/retry completes. For a security-scoped URL, your host must keep its granted access active or copy the file into its app cache. File reads are bounded and performed off the main actor. Multipart bodies are assembled in memory; keep configured file allowances suitable for your target devices. The SDK never deletes host files. Data/value parts use Swift value copies.

A Data or URL sent outside RelayFormData is a diagnostic summary, not an uploaded attachment. Repeated names/order are preserved. Caller fields cannot start `_relay_`; the SDK adds `_relay_metadata` internally. Screenshots retain their separate upload flow.

## 5. Manual retry and cancellation

The SDK creates `submissionID` for new work. Keep the original input and `RelaySendError.submissionID` after failure. In your Retry action:

```swift
let receipt = try await relay.send(
    data: originalData,
    from: hostWindow,
    options: .init(submissionID: failedSubmissionID, screenshotEnabled: false)
)
```

Here `originalData` is the saved input (JSONValue, error, object or RelayFormData), `hostWindow` is the selected `UIWindow?` and `failedSubmissionID` is the saved ID. Handle retry errors too. Do not reuse an ID for another occurrence. Retries keep the original value/files and submission-ID option.

Cancel the Task running a send to cancel owned capture/network work. `destroy()` cancels all owned sends and permanently retires the client. Neither can retract already accepted data. Errors expose `code`, optional `submissionID` and `localizedDescription`.

Retry only on the same client/relay with the saved input/files and ID; a new occurrence gets a new ID. Clear saved retries when replacing the client. A server may have accepted a request before cancellation or a lost response, so it must return the original receipt for that ID.

## Failure behavior

For quiet background reporting, use `Task { _ = try? await relay.send(data: error) }` from the client's main-actor owner. Use do/catch when your app needs the result. Operational failure does not present UI or terminate a throwing Task's owner. Configuration/context validation still throws; avoid try! for SDK calls. Process termination, exhausted memory and traps in host code cannot be recovered by the SDK.

## Context

Context adds values such as a screen or user ID. Use `try relay.setContext(["screen": .string("Checkout")])`; `relay.clearContext()` empties it. Per-send `.init(context: ...)` replaces stored context for one send. Context changes do not clear replay history. Call the recorder's `clear()` on logout or another privacy boundary. Context must be valid JSON; invalid values leave the previous context unchanged. Values are copied when sending; later changes affect future sends. Cancel old-user sends before clearing identity context on logout.

## Capture and privacy

Screenshot capture is configured locally. Pass the intended foreground app window as `from`; omit it for a send without a screenshot when replay is not attached. Use client/per-send `screenshotEnabled: false` to prohibit capture. Your global false value cannot be overridden by a send. UIKit renders only that selected window. Native screenshots are not automatically redacted; keep sensitive content out of permitted captures.

Keep the privacy manifest. Device details are collected once per send without a permission prompt. Optional replay also samples lightweight resource signals while recording. Your app's privacy disclosures must describe the data it sends.

Capture failure, no foreground host or an expired capture budget sends without an image. Drawing cannot always be interrupted; late images are ignored. An image upload failure fails the send. For `screenshot-too-large`, your UI can offer a retry with capture disabled and the same submission ID.

Device details are one-time snapshots such as OS/model, viewport, language, RAM and network hints. No persistent device ID, location, clipboard, logs or disk scan is collected. See the [field reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#device-information-and-units) for exact readings and units.

## Optional video replay

Add the **RelayReplay** product to your app target when you want video history. The base RelaySDK product contains no recorder or video encoder.

Add `import RelayReplay` to the file. Retain this property on your existing main-actor owner:

```swift
private let recorder = RelayReplayRecorder() // Automatic 1–5 frames per second.
```

In its initializer, keep the configuration from step 2 and replace the earlier client assignment with:

```swift
relay = RelayClient(configuration: configuration, replay: recorder)
```

Replay is off unless you create and attach a recorder. It keeps up to the previous ten seconds from the app window, without audio or gestures. A fixed `fps: 1...10` is also supported; nil or an invalid value uses automatic sampling. Automatic sampling starts at one FPS and adjusts every 2.5 seconds using app CPU, capture/encoder timing, memory headroom, battery, power and thermal state. It increases after three healthy samples. Rates are best effort; the SDK skips work rather than building a frame backlog.

The recorder can discover a single foreground key window. Pass `setWindow` explicitly for apps with several scenes or a preferred window. Only clients with capture enabled start recording. Keep one recorder for clients with the same API base URL, team and app identity. A recorder cannot mix scopes, and only one recorder records in a process. Client-level or per-send `screenshotEnabled: false` also prohibits a replay for that send. When replay is attached, it replaces the PNG screenshot.

Your app must arrange appropriate user consent and a recording indicator. Apple requires these for recording user activity, including screen recording. The SDK does not add recording UI, mask content or inspect private fields. See [Apple's recording rule](https://developer.apple.com/app-store/review/guidelines/#software-requirements).

A send freezes history at invocation. Event acceptance returns its normal receipt first; a separate worker then prepares and uploads the video. A missing recording is registered with an omission reason. Media failure never changes an accepted event into a failed send. Retrying the same submission ID uses its original frozen history when still available; an unknown retry ID never attaches newer history.

The compressed ring is capped at 2 MiB. These are retained-data budgets, not a total process RAM limit; peak RAM and CPU overhead have not been benchmarked. Large clips can reach the byte budget before all four lease slots are used. The recorder retains at most four frozen leases and budgets 8 MiB for its encoded ring, pinned clips, MP4 files and upload-body copies; OS encoder buffers and a bounded 720-pixel raster are additional. Video uses H.264 MP4 at a target 500 kbit/s and a maximum 720-pixel edge. It trims at real keyframes, so the available clip can be shorter than ten seconds. A frozen lease expires 60 seconds after the original send, and one media worker has 30 seconds per job. There are no automatic retries or persistent queues. Temporary MP4s stay in the SDK's own temporary folder; normal cleanup removes them, and the next recorder initialization prunes expired leftovers from a terminated process.

Use `recorder.clear()` on logout or another privacy boundary. `recorder.destroy()` stops recording and releases its resources permanently. `relay.destroy()` detaches that client without shutting down another client's shared recorder. Backgrounding clears the rolling history while preserving frozen event clips until their original expiry. Keep the addon's privacy manifest: its monotonic clock is used only for elapsed capture timings.

The optional service calls are `POST .../replays`, the returned storage POST, then `POST .../replays/{id}/complete`. They identify the already accepted submission. No recording request blocks event acceptance.

## Service configuration

HTTP Content-Type follows the request body: strings, JSON and automatic diagnostics travel inside a JSON envelope as `application/json`. RelayFormData uses `multipart/form-data` with a boundary added by the SDK or transport. File parts keep their own MIME type, such as `text/plain` or `image/png`. Do not override the multipart header yourself.

Every send posts to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. There is no settings GET. Text-only sends need one request. A selected screenshot uses `/uploads`, a binary storage upload and then the final event POST.

`RelayConfiguration.uploadLimits` controls local file checks. Defaults are 10 files, 3 MiB (3,145,728 bytes) each and 3 MiB combined:

```swift
let configuration = try RelayConfiguration(
    teamID: "your-team-id", relayID: "your-relay-id", publishableKey: "your-publishable-key",
    uploadLimits: .init(maxFiles: 2, maxFileBytes: 1_048_576, maxTotalFileBytes: 2_097_152)
)
```

Values must be nonnegative safe whole numbers. Any zero disables file parts, including empty files. Limits can be raised or lowered locally. The SDK checks count and sizes before reading file contents or sending. The service must enforce its own received-byte and abuse limits; client checks are not protection against attackers.

The send result is a receipt with `id`, `submissionId` and `receivedAt` (Swift spells the second field `submissionID`). The [API reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) defines the full server contract.

## Limits and data handling

| Resource | Limit |
| --- | --- |
| JSON data / context | 64 KiB each; 32 levels and 10,000 values |
| Diagnostic summary | 32 KiB; 8 levels, 500 nodes, 50 entries/container, 8 KiB strings; best-effort 25 ms inspection budget |
| Final JSON or multipart metadata | 128 KiB |
| Multipart structure | 1,000 caller parts; 64 KiB field names/text |
| Field name / filename / MIME | 128 / 255 / 127 UTF-8 bytes |
| Screenshot | 8 MiB; five-second capture budget, late images ignored |

Sizes use encoded UTF-8 bytes; KiB/MiB use 1,024-byte units. These resource limits are separate from configurable file allowances. Custom objects can run app code during inspection; the time budget cannot forcibly stop that code.

Only diagnostic summaries redact common credential keys. Exact JSON, form fields/files and context are not redacted. Secrets inside strings, stacks or screenshots are not detected. Send only data your app intends to share.

Publishable keys identify submission scope, not app authenticity. The service must enforce access, size and rate limits. Licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses.

After a receipt, cancelling the completed send does not stop its separate media job. Destroy that client to cancel its media, or clear the recorder to discard all retained history and media.

## Development checks

From the canonical `relay-sdk` source checkout, compile the iOS package and its test sources without starting a simulator. The generated Swift distribution repository excludes examples and release scripts:

```sh
cd "/path/to/relay-sdk/sdk/ios"
relayBuildDir="$(mktemp -d)"
xcodebuild -scheme RelaySDK -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$relayBuildDir" -jobs 2 CODE_SIGNING_ALLOWED=NO build-for-testing
```

This compiles tests; it does not run them. To run the tests, use the included example project and an installed iOS simulator. Run these checks one at a time:

```sh
cd "/path/to/relay-sdk/sdk/ios"
xcrun simctl list devices available
xcodebuild -project Examples/RelayExample/RelayExample.xcodeproj \
  -scheme RelayExample -destination 'platform=iOS Simulator,id=YOUR_SIMULATOR_UUID' \
  -jobs 2 -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- test
```

Replace the simulator UUID with one from the list. The package's UIKit code needs an iOS destination; a macOS-only `swift test` is not equivalent. See [AGENTS.md](AGENTS.md) and [verification](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md) for check scope.
