# iOS agent guide

Read the host instructions and [README.md](README.md). Reuse its existing owner/window.

## Integrate

Link the complete local RelaySDK package on iOS 15+/Swift 5.9+, including PrivacyInfo.xcprivacy. Keep a main-actor `RelayClient`. Create `RelayConfiguration` with required teamID, relayID and publishableKey.

`send(data: Any?, from: UIWindow?, options:)` is async throws and returns RelayReceipt. The same-label JSONValue overload supports .object literals. nil becomes JSON null. Errors/cycles/stored objects normalize automatically. No presenter, diagnostic flag or converter is needed. Missing window omits image/window readings.

## Errors, objects and retry

Inside the retained main-actor owner of relay:

```swift
import RelaySDK
var failed: (input: Any?, submissionID: String)?
func report(_ input: Any?, submissionID: String? = nil) async throws -> RelayReceipt {
    failed = nil
    do {
        return try await relay.send(data: input, options: .init(submissionID: submissionID))
    } catch let error as RelaySendError {
        if let id = error.submissionID { failed = (input, id) }
        throw error
    }
}
```

Pass caughtError directly and catch reporting failure separately from app recovery. NSError exposes domain/code/description/userInfo/underlying errors, not a throw-site stack. Use a dictionary for selected fields; computed properties/custom mirrors are skipped. Manual Retry copies/checks failed input/ID and calls report again. New occurrences omit the ID.

## Files, lifetime and changes

RelayFormData append accepts text, Data or local file URLs. Append does not throw; send validates/reads files. Keep URLs readable/unchanged and any security-scoped grant active, or copy to host cache. Data/URL outside the builder is only diagnostic data. Never delete caller files. Bodies are assembled in memory; backend allowances must suit target devices.

Cancel the send Task or destroy the client. Native captures are not masked. Keep window-specific capture and late-result cleanup; no swizzling, window replacement, first-responder ownership or motion handlers.

Edit Sources/RelaySDK; RN stages these sources. Use the README's iOS simulator tests; macOS swift test does not check UIKit. Run one build/runtime at a time and report unavailable checks.

## Contract and safety rules

- Bind `teamId`/`relayId` at creation. Use one client per destination, at most four active sends per client. When replacing a client, clear its owner's saved retry state.
- `send` preserves ordinary JSON. Errors, cycles and other non-JSON values get a size-limited diagnostic summary. Valid JSON over a byte/depth/node limit must fail, never silently truncate. No diagnostic flag, converter or extra send method.
- GET current settings, then POST to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. Use the actual body type: JSON envelope is `application/json`; form data is multipart with a generated boundary. Each file part has its own MIME type.
- Preserve form order/repeats/binary. Reject caller `_relay_` names; append `_relay_metadata` JSON with `kind: data` and no `data` member. Captured screenshots use their separate `/uploads` flow.
- Apply valid backend uploadLimits after GET, before file reads/capture/upload. Omitted limits on a valid enabled response use 10 files/3 MiB each/total; backend values may raise/lower them. Any zero disables file parts. Null/malformed limits or a failed/disabled GET never authorize fallback sends.
- Keep the README's resource bounds: JSON/context 64 KiB each, metadata 128 KiB, diagnostics 32 KiB, multipart 1,000 caller parts/64 KiB names+text and screenshot 8 MiB/5-second capture budget. These are separate from file policy.
- Context replaces rather than merges and is copied per send. Cancel old-user work before clearing identity context. Global/backend capture restrictions win over per-send enabling.
- Only diagnostic summaries redact common credential keys. Exact JSON, context, fields/files and screenshots are not automatically redacted. Keep app error recovery separate from reporting failure.

The app owns all UI and file selection. Add no UI, automatic error interception, polling, gestures, queue, permissions or runtime dependency. Preserve required resources/notices. Licensing stays UNLICENSED; do not publish unless requested.
