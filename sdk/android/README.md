# Relay for Android

A small Kotlin library for sending JSON and diagnostics. It does not present UI. Your Views or Compose app owns its form, error handling and outcome messages. Requires API 24+; this checkout builds with JDK 17 and compile SDK 36.

## Before you start

You need a compatible API URL, team ID, relay ID and publishable key. The default URL is `https://api.feedbackrelay.app`; this repository does not deploy that production backend or create credentials. Set `baseUrl` for another compatible service.

A client always sends to its configured team/relay. Reuse it for repeated sends; create another client for another destination. Up to four sends can run at once per client.

## 1. Include the library

The SDK is not published to Maven. Keep the complete `sdk/android/library` folder, including its manifest, and include it in your host's `settings.gradle.kts`:

```kotlin
include(":relay-sdk")
project(":relay-sdk").projectDir = file("/absolute/path/to/relay-sdk/sdk/android/library")
```

Add this dependency to the app module:

```kotlin
dependencies {
    implementation(project(":relay-sdk"))
}
```

Replace the absolute path. Use your host's compatible Android/Kotlin plugins; this checkout uses AGP 8.13.2 and Kotlin 2.2.0. The library manifest supplies normal INTERNET and ACCESS_NETWORK_STATE permissions; no runtime permission dialog is added. No UI resource, media asset or third-party runtime library is required.

## 2. Create a client

Retain one client in your existing Application or another suitable app owner. This example uses an Application subclass; keep your app's package declaration above the imports:

```kotlin
import android.app.Application
import app.feedbackrelay.sdk.RelayClient
import app.feedbackrelay.sdk.RelayConfiguration

class ExampleApplication : Application() {
    lateinit var relay: RelayClient
        private set

    override fun onCreate() {
        super.onCreate()
        relay = RelayClient(this, RelayConfiguration(
            teamId = "your-team-id",
            relayId = "your-relay-id",
            publishableKey = "your-publishable-key",
        ))
    }
}
```

Register that subclass as `android:name=".ExampleApplication"` on your existing manifest's `<application>`. If you already have an Application subclass, add the property/setup there instead of creating another.

App identity/version/build default to the package; optional `appId`, `appVersion`, `appBuild`, `context` and screenshot restriction are configurable. `connectTimeoutMillis` defaults to 15,000 and `readTimeoutMillis` to 30,000; both must be positive. Construction does not fetch settings.

## 3. Send data, errors and objects

Put this in your Activity's button/action handler:

```kotlin
import app.feedbackrelay.sdk.RelaySendException
import app.feedbackrelay.sdk.RelaySendOptions

val relay = (application as ExampleApplication).relay
val operation = relay.send(
    data = mapOf("message" to "Checkout did not respond", "rating" to 3),
    activity = this,
) { result ->
    result.onSuccess { receipt ->
        // Show success. receipt has id, submissionId and receivedAt.
    }.onFailure { error ->
        if (error is RelaySendException) {
            // Show failure; retain error.submissionId for manual retry.
        }
    }
}
```

Callbacks run once on the main thread. The returned `RelayOperation` exposes its submission ID and `cancel()`. The send runs asynchronously; no coroutine library is needed.

`send` accepts Char/CharSequence (including StringBuilder and Android Editable) as exact strings, plus finite JSON primitives, string-keyed maps, lists and JSONObject/JSONArray. Kotlin arrays, including ByteArray, are exact JSON arrays unless wrapped as an attachment. Errors, cycles and non-JSON objects become size-limited diagnostic JSON automatically. Oversized/deep valid JSON fails instead of being truncated. Pass an error or custom object directly to the same `send` method:

```kotlin
relay.send(caughtThrowable, this) { result ->
    // Handle reporting success/failure separately from app recovery.
}
relay.send(
    mapOf("screen" to model.screen, "itemCount" to model.itemCount),
    this,
) { result -> /* Update your UI. */ }
```

These snippets belong inside your existing error handler/Activity, where `caughtThrowable` or `model` is available. Available app-defined stored fields (including private fields) are inspected without getters; private platform internals are skipped. R8 can rename/strip reflected fields, so use maps for stable business-data names. Diagnostic cycles are supported. Throwable includes available type/message/stack/cause/suppressed errors. Do not stringify it first.

## 4. Send multipart fields and files

```kotlin
import app.feedbackrelay.sdk.RelayFormData

val form = RelayFormData()
    .append("tag", "one")
    .append("tag", "two")
    .append("attachment", "Example notes".toByteArray(), "note.txt", "text/plain")
relay.send(form, this) { result -> /* Update your UI. */ }
```

Byte append copies the bytes. Existing files use `.append("attachment", file = localFile, contentType = "text/plain")`; an optional `filename` overrides `file.name`. For a readable Android Uri, use `.append("attachment", uri = localUri, filename = "note.txt", contentType = "text/plain")`. Supply an existing host URI grant; the SDK requests no permission or picker. Keep File/Uri inputs readable and unchanged through completion and retry; the SDK never deletes them.

Form text, names and file paths must be valid Unicode; malformed text returns invalid-data. Repeated names/order are preserved. Caller fields cannot start `_relay_`; `_relay_metadata` is added internally. Attachments are real binary multipart, not JSON/base64 or screenshot fields. Multipart bodies are assembled in memory; keep backend file allowances suitable for your target devices.

## 5. Retry, cancel and clean up

Save original input and the failure's submission ID. An explicit Retry action uses:

```kotlin
relay.send(
    originalData, this,
    RelaySendOptions(submissionId = failedSubmissionId, screenshotEnabled = false),
) { result -> /* Handle retry result. */ }
```

Do not immediately run this after failure; connect it to your Retry action. New occurrences omit `submissionId`. Retries keep the same original input/files and ID.

`operation.cancel()` cancels that send. `relay.destroy()` cancels all owned sends and permanently retires the client. Retire a screen's pending operations when that screen's work is no longer needed; do not destroy an Application-owned client on every rotation. Cancellation cannot undo already accepted data.

Retry only on the same client/relay with the saved input/files and ID; a new occurrence gets a new ID. Clear saved retries when replacing the client. A server may have accepted a request before cancellation or a lost response, so it must return the original receipt for that ID.

## Context

Use `relay.setContext(mapOf("screen" to "Checkout"))` to replace stored context, or `relay.clearContext()` to empty it. `RelaySendOptions(context = ...)` replaces context for one send. Context must be valid JSON; invalid values leave the previous context unchanged. Values are copied when sending; later changes affect future sends. Cancel old-user sends before clearing identity context on logout.

## Capture and privacy

The backend decides whether capture is allowed. Pass the intended foreground Activity; use client/per-send `screenshotEnabled = false` to prohibit capture. Without an Activity, sends still work but omit capture/window readings. `FLAG_SECURE` is honored. PixelCopy is used on API 26+; API 24–25 View rendering may miss hardware surfaces. Native images are not automatically masked.

Device details are collected once per send without a runtime permission prompt or background monitoring.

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

From this SDK folder, with JDK 17 and the Android SDK configured:

```sh
./gradlew --no-daemon --max-workers=2 \
  :library:testDebugUnitTest :library:lintRelease :library:assembleRelease
```

Use one device for example/instrumented checks and run builds serially. Rebuild your host after SDK edits; it links source directly. See [AGENTS.md](AGENTS.md) and [verification](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md).
