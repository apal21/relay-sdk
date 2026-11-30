# Relay for iOS

A Swift package that sends JSON or diagnostics without presenting UI. Your app owns its forms, error handling and success/error messages. Requires iOS 15+, Swift 5.9+ and Xcode. There is no external runtime dependency.

## Before you start

You need a compatible API URL, team ID, relay ID and publishable key. The default URL is `https://api.feedbackrelay.app`; this repository does not deploy that production backend or create credentials. Set `baseURL` for another compatible service.

A client always sends to its configured team/relay. Reuse it for repeated sends; create another client for another destination. Up to four sends can run at once per client.

## 1. Install

1. Keep this complete local package, including `Sources/RelaySDK/Resources/PrivacyInfo.xcprivacy`.
2. In your app's Xcode project, choose **File → Add Package Dependencies… → Add Local…** and select `sdk/ios`, the folder containing `Package.swift`.
3. Add the **RelaySDK** product to your app target and build. Its Swift files can now `import RelaySDK`.

The package is not published. Rebuild after editing local package source. Only the library target and required privacy resource ship in your app.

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

These append calls do not throw; validation/read failures return through the send error. For an existing local file, use `form.append("attachment", file: localURL, mimeType: "text/plain")`; an optional `filename:` overrides its name. Keep it readable and unchanged until send/retry completes. For a security-scoped URL, your host must keep its granted access active or copy the file into its app cache. File reads are bounded and performed off the main actor. Multipart bodies are assembled in memory; keep backend file allowances suitable for your target devices. The SDK never deletes host files. Data/value parts use Swift value copies.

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

## Context

Context adds values such as a screen or user ID. Use `try relay.setContext(["screen": .string("Checkout")])`; `relay.clearContext()` empties it. Per-send `.init(context: ...)` replaces stored context for one send. Context must be valid JSON; invalid values leave the previous context unchanged. Values are copied when sending; later changes affect future sends. Cancel old-user sends before clearing identity context on logout.

## Capture and privacy

The backend decides whether capture is allowed. Pass the intended foreground app window as `from`; omit it for a send without a screenshot. Use client/per-send `screenshotEnabled: false` to prohibit capture. Your global false value cannot be overridden by a send. UIKit renders only that selected window. Native screenshots are not automatically redacted; keep sensitive content out of permitted captures.

Keep the privacy manifest. Device details are collected once per send without a permission prompt or background monitoring. Your app's privacy disclosures must describe the data it sends.

Capture failure, no foreground host or an expired capture budget sends without an image. Drawing cannot always be interrupted; late images are ignored. An image upload failure fails the send. For `screenshot-too-large`, your UI can offer a retry with capture disabled and the same submission ID.

Device details are one-time snapshots such as OS/model, viewport, language, RAM and network hints. No persistent device ID, location, clipboard, logs or disk scan is collected. See the [field reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#device-information-and-units) for exact readings and units.

## Service configuration

HTTP Content-Type follows the request body: strings, JSON and automatic diagnostics travel inside a JSON envelope as `application/json`. RelayFormData uses `multipart/form-data` with a boundary added by the SDK or transport. File parts keep their own MIME type, such as `text/plain` or `image/png`. Do not override the multipart header yourself.

Every send uses `GET` and final `POST` at `/v1/sdk/teams/{teamId}/relays/{relayId}`, with header `X-Relay-Key`. The default service base is configurable. GET must return:

```json
{
  "schemaVersion": 2,
  "enabled": true,
  "screenshotEnabled": true,
  "uploadLimits": {
    "maxFiles": 2,
    "maxFileBytes": 1048576,
    "maxTotalFileBytes": 2097152
  }
}
```

`schemaVersion`, `enabled` and `screenshotEnabled` are required. The optional `uploadLimits` example allows two files, 1 MiB each and 2 MiB combined. All three limit values must be nonnegative safe whole numbers.

If a valid, enabled response omits limits, defaults are 10 files, 3 MiB (3,145,728 bytes) each and 3 MiB combined. Backend limits can raise or lower these defaults. Any zero disables file parts, including empty files. Null/incomplete/invalid limits reject the response. Failed requests and disabled relays never permit a fallback submission.

After GET, the SDK checks file count and sizes before reading contents, capturing or uploading. The service must also check the received bytes; client checks are not abuse protection.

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

Sizes use encoded UTF-8 bytes; KiB/MiB use 1,024-byte units. These resource limits are separate from backend file allowances. Custom objects can run app code during inspection; the time budget cannot forcibly stop that code.

Only diagnostic summaries redact common credential keys. Exact JSON, form fields/files and context are not redacted. Secrets inside strings, stacks or screenshots are not detected. Send only data your app intends to share.

Publishable keys identify submission scope, not app authenticity. The service must enforce access, size and rate limits. Licensing stays `UNLICENSED`.

## Development checks

Use the included example project and an installed iOS simulator, one at a time:

```sh
cd "/path/to/relay-sdk/sdk/ios"
xcrun simctl list devices available
xcodebuild -project Examples/RelayExample/RelayExample.xcodeproj \
  -scheme RelayExample -destination 'platform=iOS Simulator,id=YOUR_SIMULATOR_UUID' \
  -jobs 2 -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- test
```

Replace the simulator UUID with one from the list. The package's UIKit code needs an iOS destination; a macOS-only `swift test` is not equivalent. See [AGENTS.md](AGENTS.md) and [verification](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md) for check scope.
