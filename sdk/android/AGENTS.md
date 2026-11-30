# Android agent guide

Read the host instructions and [README.md](README.md). Reuse its Application/Activity and UI.

## Integrate

Include the whole library module, namespace app.feedbackrelay.sdk, API 24+. This checkout uses compile SDK 36, JDK 17, AGP 8.13.2 and Kotlin 2.2.0; inspect host plugins before changing versions. Keep normal INTERNET/ACCESS_NETWORK_STATE declarations; no runtime prompt is needed.

Retain RelayClient(application,RelayConfiguration(teamId,relayId,publishableKey,...)). `send(data, activity?, options, callback)` returns RelayOperation with submissionId/cancel; its Result<RelayReceipt> callback runs once on main. Char/CharSequence/native arrays are exact JSON-compatible values. Errors/cycles/custom objects normalize automatically; oversized valid JSON fails. Missing Activity omits capture/window readings.

## Errors, objects and retry

With relay in the retained owner:

```kotlin
import app.feedbackrelay.sdk.*
var failed: Pair<Any?, String>? = null
fun report(input: Any?, submissionId: String? = null) {
    failed = null
    relay.send(input, options = RelaySendOptions(submissionId = submissionId)) { result ->
        val error = result.exceptionOrNull()
        if (error is RelaySendException) failed = input to error.submissionId
        // Update the host UI.
    }
}
```

Pass caughtThrowable directly; keep app recovery separate. Throwable includes message/stack/cause/suppressed errors. App stored fields, including private backing fields, are best effort; getters/private platform internals are skipped. R8 may rename/strip fields, so maps keep stable names. Manual Retry copies/checks failed input/ID; new work omits the ID.

## Files, lifetime and changes

RelayFormData append supports text, copied ByteArray, File or Uri with filename/type. Keep File/Uri readable/unchanged and existing grants active through completion/retry. Native arrays are JSON unless appended as files. Never delete caller files. Multipart bodies are buffered; backend allowances must suit target devices.

Cancel screen operations when retired; do not destroy an Application-owned client on rotation. Honor FLAG_SECURE before/after capture; keep PixelCopy/API 24–25 fallback and late-result cleanup.

Edit library/src/main/java/app/feedbackrelay/sdk; RN stages shared helpers. Run the README's unit/lint/AAR checks with two workers, then one device for capture/lifecycle changes. Keep tests/development outputs out of runtime packages.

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
