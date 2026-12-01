# Relay for Android

A small Kotlin library for sending JSON and diagnostics. It does not present UI. Your Views or Compose app owns its form, error handling and outcome messages. Core requires API 24+ (Android 7). The optional replay module can install there but records only on API 26+ (Android 8); older devices omit video. This checkout builds with JDK 17 and compile SDK 36.

## Before you start

You need a compatible API URL, team ID, relay ID and publishable key. The default URL is `https://api.feedbackrelay.app`; this repository does not deploy that production backend or create credentials. Set `baseUrl` for another compatible service.

A client always sends to its configured team/relay. Reuse it for repeated sends; create another client for another destination. Up to four sends can run at once per client.

## 1. Install

Version `0.1.1` is available on Maven Central for both core and optional replay.

In your project's `settings.gradle.kts`, add `mavenCentral()` to the existing dependency repositories if it is missing. Keep your other repositories:

```kotlin
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
```

In the app module's `build.gradle.kts`, add:

```kotlin
dependencies {
    implementation("app.feedbackrelay:relay-sdk:0.1.1")
}
```

Sync Gradle and build your app. Add the [optional replay dependency](#optional-ten-second-video-replay) only when needed. Do not copy individual Kotlin files. The npm packages are for React Native hosts; [contributor development](#contributor-development) covers local SDK source changes.

The library manifest supplies normal INTERNET and ACCESS_NETWORK_STATE permissions; no runtime permission dialog is added. No UI resource, media asset or third-party runtime library is required.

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

App identity/version/build default to the package; optional `appId`, `appVersion`, `appBuild`, `context` and screenshot restriction are configurable. `connectTimeoutMillis` defaults to 15,000 and `readTimeoutMillis` to 30,000; both must be positive. All settings are local. The SDK never fetches settings.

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

Form text, names and file paths must be valid Unicode; malformed text returns invalid-data. Repeated names/order are preserved. Caller fields cannot start `_relay_`; `_relay_metadata` is added internally. Attachments are real binary multipart, not JSON/base64 or screenshot fields. Multipart bodies are assembled in memory; keep file allowances suitable for your target devices.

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

## Inspect collected data

Use the optional per-send observer for collected JSON and the actual captured PNG:

```kotlin
var collectedPNG: ByteArray? = null
relay.send(
    data = mapOf("message" to "Example"),
    activity = this,
    options = RelaySendOptions(onCollected = { json, png ->
        collectedPNG = png
        // Save/display json separately from delivery status.
    }),
) { result -> /* Show the delivery result. */ }
```

The callback runs once on main after collection/validation and before delivery. `png` is a detached ByteArray copy your app can retain; changing it cannot change SDK delivery. Decode it off main with BitmapFactory and show the result in your own ImageView. No second capture is taken. It is null when capture is absent or replay replaces PNG.

The JSON contains `{ submission, formData? }`: normalized data/metadata and PNG/file descriptors, not binary bytes, SDK keys or internal URIs. Explicit input/context remain. Video uses the recorder's local preview API. Keep the callback short; ordinary exceptions are contained. Clean up host-held images when replacing/closing them. A preview can survive delivery failure, but only a receipt confirms acceptance. Omitting the observer adds no preview serialization/copy or UI. See the [snapshot reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#local-collection-observer).

## Failure behavior

For quiet background reporting, keep the required result callback empty: `relay.send(error) { }`. The SDK presents no UI and contains ordinary callback exceptions after releasing the operation. Use the callback result when your app needs to handle failure. Configuration/context validation can still throw; handle invalid setup in your host. Process termination, exhausted memory and fatal host errors cannot be recovered by the SDK.

## Context

Use `relay.setContext(mapOf("screen" to "Checkout"))` to replace stored context, or `relay.clearContext()` to empty it. `RelaySendOptions(context = ...)` replaces context for one send. Context must be valid JSON; invalid values leave the previous context unchanged. Values are copied when sending; later changes affect future sends. Cancel old-user sends before clearing identity context on logout.

## Capture and privacy

Pass the intended foreground Activity for a screenshot. Client/per-send `screenshotEnabled = false` prohibits capture. Without an Activity, ordinary sends omit the screenshot and window readings. `FLAG_SECURE` is honored. PixelCopy is used on API 26+; API 24–25 View rendering may miss hardware surfaces. Native images are not automatically masked. Optional replay uses the foreground Activity observed by its recorder.

Device details are collected once per send without a runtime permission prompt. Optional replay also samples local app resource signals while recording to control FPS; its CPU overhead has not been benchmarked.

Capture failure, no foreground host or an expired capture budget sends without an image. Drawing cannot always be interrupted; late images are ignored. A PNG upload failure fails the send. For `screenshot-too-large`, your UI can offer a retry with capture disabled and the same submission ID.

Device details are one-time snapshots such as OS/model, viewport, language, RAM and network hints. Native `batteryLevel` is a fraction from 0 to 1: multiply by 100 for a percentage, or display Unavailable when absent (including on some simulators/emulators). No persistent device ID, location, clipboard, logs or disk scan is collected. See the [field reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#device-information-and-units) for exact readings and units.

## Service configuration

HTTP Content-Type follows the request body: strings, JSON and automatic diagnostics travel inside a JSON envelope as `application/json`. RelayFormData uses `multipart/form-data` with a boundary added by the SDK or transport. File parts keep their own MIME type, such as `text/plain` or `image/png`. Do not override the multipart header yourself.

Every send posts to `/v1/sdk/teams/{teamId}/relays/{relayId}`, with header `X-Relay-Key`. There is no settings request. Configure file limits when creating the client:

```kotlin
import app.feedbackrelay.sdk.RelayUploadLimits

val limits = RelayUploadLimits(
    maxFiles = 10,
    maxFileBytes = 3_145_728,
    maxTotalFileBytes = 3_145_728,
)
// Add uploadLimits = limits to RelayConfiguration(...).
```

These are the defaults: 10 files, 3 MiB each and 3 MiB combined. Values must be nonnegative safe whole numbers; any zero disables file parts, including empty files. The SDK checks file count and sizes before reading contents, capturing or uploading. The service must enforce its own limits; local checks are not abuse protection.

The send result is a receipt with `id`, `submissionId` and `receivedAt` (Swift spells the second field `submissionID`). The [API reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) defines the full server contract.

## Optional ten-second video replay

Replay is a separate dependency. Apps that omit it keep the core SDK free of encoder code. In your app module's `build.gradle.kts`, add:

```kotlin
dependencies {
    implementation("app.feedbackrelay:relay-replay:0.1.1")
}
```

Replay brings in the matching core SDK automatically, so a separate `relay-sdk` dependency is optional. Both use `mavenCentral()`.

Keep a `lateinit var recorder: RelayReplayRecorder` property on your Application. Inside `onCreate()`, after `super.onCreate()`, replace the earlier client assignment with:

```kotlin
import app.feedbackrelay.replay.RelayReplayRecorder

recorder = RelayReplayRecorder(this) // Automatic: starts at 1 FPS, adapts from 1–5.
relay = RelayClient(this, RelayConfiguration(
    teamId = "your-team-id",
    relayId = "your-relay-id",
    publishableKey = "your-publishable-key",
    replay = recorder,
))
```

For a fixed rate, use `RelayReplayRecorder(this, fps = 5)`. Fixed rates are 1–10 FPS; null or an invalid value selects automatic mode. Rates are targets: busy devices drop work instead of queuing captures.

Read `val selectedFps = recorder.currentFps` for the selected adaptive/fixed target. This Int? is null while inactive, unavailable, backgrounded or destroyed. It is not measured encoded/delivered FPS. The getter adds no SDK timer or uploaded data; your app controls label updates.

**Automatic FPS:** Auto uses smoothed capture cost, app CPU/heap, power saver, known battery from 0–14%, thermal state and missed capture opportunities. Resource pressure forces 1 FPS, and an increase needs three healthy checks. Its thresholds differ from iOS. See the [complete Android rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules).

Replay records only the foreground app window, with no audio, gestures, screen-sharing prompt or new permissions. It requires Android 8/API 26 at runtime; the library still installs on API 24–25 and submits without video there. Camera/video/OpenGL surfaces and separate windows can be absent. Protected content is never bypassed. Rotation/backgrounding clear rolling history; already-frozen submissions can finish.

Each send freezes up to ten seconds of preceding history. H.264 clips start at an available keyframe, so they can be shorter. There is a 2 MiB encoded ring and an 8 MiB SDK-controlled retained-data budget, including snapshots, file reservations and the capture bitmap. Platform encoder/GPU allocations are additional. Up to four frozen media leases and one upload job are retained per recorder scope. Leases expire 60 seconds after invocation; muxing/upload/completion share a 30-second job budget. Expired SDK clips left by process termination are removed from the private replay cache on the next recorder start. There are no automatic replay retries.

Video replaces the ordinary PNG path. The event submits first, and its receipt does not wait for replay. A later best-effort request attempts to attach the MP4 or report an omission; a failed request can leave media pending or unknown. Replay failure never changes an accepted event receipt. The service must implement the [replay endpoints](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md).

An ordinary event failure retains its original frozen media for a manual retry within the lease. An explicit retry without a live lease omits replay; it never records a newer screen as old evidence. `screenshotEnabled = false` also prohibits replay for that client/send.

Use `recorder.clear()` at a user/account boundary after cancelling old-user operations; then clear identity context and your saved retries. Context changes alone do not clear shared recording. `recorder.destroy()` cancels its work and releases resources permanently; `relay.destroy()` detaches that client. Retain Application-owned objects across rotation. Only one capture pipeline can run per app process. Clients with the same Application/backend/team/app identity and FPS policy share it; conflicting or still-retiring recorders can omit video.

### Play a local preview before sending

Call `recorder.observe(this)` from your Activity's `onResume` so an already-foreground Activity can supply recording history. After a few seconds, your own Preview action can request a local clip without Send or a running Relay service:

```kotlin
fun copyLocalPreview(onReady: (java.io.File?) -> Unit): AutoCloseable {
    return recorder.preview { clip ->
        val source = clip.file
        if (source == null) {
            clip.release()
            onReady(null) // Show clip.omitted if needed.
            return@preview
        }
        Thread {
            val owned = java.io.File(cacheDir, "relay-preview-${java.util.UUID.randomUUID()}.mp4")
            var result: java.io.File? = null
            try { source.copyTo(owned); result = owned }
            catch (error: Exception) { owned.delete() }
            finally { clip.release() }
            runOnUiThread { onReady(result) }
        }.start()
    }
}
```

Put this helper in your Activity; `recorder` is the retained recorder above. `onReady` runs on main with a host-owned copy or null. Play that copy with your VideoView/existing player, and ignore late results if the screen has closed. The SDK callback runs on main, so the helper copies off main before releasing. RelayReplayMedia has optional `file`/`omitted`, `byteSize`, `width`, `height`, `durationMs`, pre-event offsets and `expiresAt` (Unix milliseconds), plus idempotent `release()`/`close()`. Read byteSize before release. Keep the returned AutoCloseable handle and close it when canceling/replacing preview or onPause; it cancels only that preview, not shared recording. The borrowed file can disappear on release, clear, destroy or its 60-second expiry. Delete your host-owned copy when replacing/closing playback; it is outside SDK retention budgets. The SDK adds no player library.

One preview can be pending/held at a time, using the existing worker, four lease slots and byte limits. Unavailable/prohibited capture or busy resources return an omission. Preview creates no receipt or upload, and a later send freezes its own event history.

## Limits and data handling

| Resource | Limit |
| --- | --- |
| JSON data / context | 64 KiB each; 32 levels and 10,000 values |
| Diagnostic summary | 32 KiB; 8 levels, 500 nodes, 50 entries/container, 8 KiB strings; best-effort 25 ms inspection budget |
| Final JSON or multipart metadata | 128 KiB |
| Multipart structure | 1,000 caller parts; 64 KiB field names/text |
| Field name / filename / MIME | 128 / 255 / 127 UTF-8 bytes |
| Screenshot | 8 MiB; five-second capture budget, late images ignored |

Sizes use encoded UTF-8 bytes; KiB/MiB use 1,024-byte units. These resource limits are separate from local file allowances. Custom objects can run app code during inspection; the time budget cannot forcibly stop that code.

Only diagnostic summaries redact common credential keys. Exact JSON, form fields/files and context are not redacted. Secrets inside strings, stacks or screenshots are not detected. Send only data your app intends to share.

Publishable keys identify submission scope, not app authenticity. The service must enforce access, size and rate limits. Licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses.

After a receipt, cancelling the completed send does not stop its separate media job. Destroy that client to cancel its media, or clear the recorder to discard all retained history and media.

## Contributor development

For local native development, keep the complete `sdk/android/library` folder, including its manifest, and include it in your host's `settings.gradle.kts`:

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

Replace the absolute path. Use compatible host plugins; this checkout uses AGP 8.13.2 and Kotlin 2.2.0. This is a local contributor setup, not a Maven release.

For local replay development, also include the complete sibling `sdk/android/replay` folder:

```kotlin
// settings.gradle.kts
include(":relay-replay")
project(":relay-replay").projectDir = file("/absolute/path/to/relay-sdk/sdk/android/replay")

// app/build.gradle.kts dependencies
implementation(project(":relay-replay"))
```

The replay module finds the included core module by its sibling `library` folder, regardless of its Gradle name. Use local project dependencies instead of Maven dependencies while editing SDK sources.

### Checks

From this SDK folder, with JDK 17 and the Android SDK configured:

```sh
./gradlew --no-daemon --max-workers=2 \
  :library:testDebugUnitTest :library:lintRelease :library:assembleRelease \
  :replay:testDebugUnitTest :replay:lintRelease :replay:assembleRelease
```

Use one device for example/instrumented checks and run builds serially. Rebuild your host after SDK edits; it links source directly. See [AGENTS.md](AGENTS.md) and [verification](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md).
