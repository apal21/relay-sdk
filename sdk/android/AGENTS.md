# Android feedback SDK: agent guide

Use this guide to integrate the existing SDK into a Kotlin app. Read the app's own instructions and [README.md](README.md) first. Reuse its Views/Compose UI and lifecycle; do not build another feedback screen or transport.

## Install and initialize

1. The SDK supports API 24+. Its source build uses compile SDK 36, JDK 17, AGP 8.13.2 and Kotlin 2.2.0. Inspect the host toolchain first; do not upgrade its plugins blindly.
2. It is not published to Maven. Include the `library` module through the host's settings file and add `implementation(project(":feedbackSdk"))`, following the README. Keep its manifest and resources together.
3. Retain one `FeedbackClient` in the existing `Application` subclass. Register that subclass in the manifest; do not create clients in Activity recreation or Compose recomposition.
4. Choose exactly one submission mode. Production uses supplied service values; replace the placeholders below, without inventing an API, account or key.

```kotlin
val client = FeedbackClient(application, delivery = FeedbackDeliveryConfiguration(
    baseUrl = "https://your-api.example.com",
    projectId = "your-project-uuid",
    triggerId = "your-trigger-uuid",
    publishableKey = "your-publishable-project-key",
))
```

Imports are from `dev.feedback.sdk`. Here `application` is the existing Application instance (`this` inside its `onCreate`); store `client` in that owner. For an explicitly local integration use the `FeedbackClient(application) { report, completion -> ... }` overload instead. To combine a custom handler with backend settings, use `remoteConfiguration`, not `delivery`. Callback-only local mode always uses the fixed form.

## Invoke the configured trigger

Connect the retained client to an existing action:

```kotlin
client.invoke(mapOf("screen" to "help"), activity = activity) { result ->
    // Handle failure or result.getOrNull()?.status in the existing UI.
}
```

A form needs a live, visible and focused Activity. An event can omit `activity`, sending without an image or window-specific diagnostics. Callbacks run on the main thread. `invoke` waits for initial settings; form-only `open` requires configuration loaded first through `refreshConfiguration`.

- Status is `presented`, `alreadyOpen` or `submitted`. Only `submitted` confirms acceptance and includes `reportId`. Repeated form calls keep the original draft/data; another pending event call fails as busy.
- The form remains a text area, optional removable screenshot, Submit and Close. Do not add dynamic fields or a global exception handler.
- Pass strings, Throwables and objects directly to `invoke`; it bounds data and handles cycles. Maps, arrays and JSONObject/JSONArray are supported. Throwable includes available stack/cause/suppressed details. Only public instance fields are inspected on other objects; pass a map to select Kotlin property values. Do not add private reflection or your own object serializer.
- Context stays strict JSON through `setContext`, `clearContext` or invocation options. Per-invocation context replaces configured context. On logout, `close()` before clearing context.

## Backend configuration

One client has one `triggerId`. Built-in delivery uses GET for settings and POST for reports at the exact same URL, with `X-Feedback-Key`:

```text
/v1/sdk/projects/{projectId}/triggers/{triggerId}
```

A compatible GET response is:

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

`form` presents feedback; `event` submits without UI. The backend controls enabled state, screenshots and optional form shake; `shortcut` is for web. Do not use `formId` or append `/configuration` or `/events`. The SDK handles `/uploads`, binary upload and the matching receipt. Refresh explicitly for later settings; there is no polling or persistent cache. Keys are publishable submission credentials, not app attestation; never embed server credentials.

## Privacy, cancellation and cleanup

- Host/global or invocation `screenshotEnabled: false` can restrict capture; enabling cannot override backend disabling. Honor `FLAG_SECURE`. Native screenshots are not automatically redacted; event capture has no preview or user Submit step.
- Shake needs no motion hook and runs only for enabled form triggers with a foreground host. When initialization happens after Activity resume, seed `setHostActivity(activity)` before relying on shake. Do not keep accelerometers running separately.
- Start asynchronous work in a custom handler and return promptly. Call `completion.success()` only after it finishes, or `failure(...)` to retain a form draft. Observe `completion.onCancel`. Read/copy `report.screenshot?.data` before either completion result; `toJson()` excludes binary bytes.
- Event delivery failure exposes `FeedbackInvocationException.reportId`. Explicitly retry with the original input and `FeedbackInvocationOptions(reportId = failed.reportId)`; for an oversized image also disable capture. There is no automatic retry or queue.
- `close()` cancels current work and keeps the client reusable. `destroy()` permanently releases it. Do not destroy an Application-owned client from every Activity's `onDestroy`; rotation also calls that method.
- Preserve the existing normal `INTERNET`/`ACCESS_NETWORK_STATE` declarations. Add no permissions, diagnostic collectors, libraries, assets or tracking. Host privacy disclosures still apply to supplied data and screenshots.

## Verify an integration or SDK change

Build the host app. Check form presentation, removal, failure/retry, Close during submission, rotation/backgrounding and the configured event path. Do not claim live delivery without testing a compatible service.

Canonical source is `library/src/main/java/dev/feedback/sdk`; client/models, delivery, payload, capture and UI are separate. For SDK source changes, keep README examples aligned. From this SDK checkout, with JDK 17 and Android SDK configured:

```sh
./gradlew --no-daemon --max-workers=2 :library:testDebugUnitTest :library:lintRelease :library:assembleRelease
```

For UI/capture/lifecycle changes, connect a device/emulator and run `./gradlew --no-daemon --max-workers=2 :example:connectedDebugAndroidTest` from the same directory. Run only checks affected by the change and report unavailable checks. Documentation-only changes need link/example checks, not a full native rebuild. Keep licensing unchanged and do not publish unless requested.
