# Android feedback SDK

Version 0.1.0 follows a backend trigger: `form` opens feedback text, an optional removable screenshot, Submit and Close; `event` sends supplied data without UI. The form uses Android Views over a Views or Compose host, with optional foreground shake.

Production setup uses a compatible deployed API, project/trigger IDs and a publishable key. Each client has one trigger ID. The SDK fetches its behavior from that backend and submits directly to it. Custom callbacks and an explicit backend-free local mode remain available. A package ID is metadata, not proof of an authentic installation.

For agent-assisted integration, explicitly point your coding agent to [AGENTS.md](AGENTS.md). Instructions inside an SDK may not be discovered automatically from your app's working folder.

## 1. Requirements

- Android 7.0 / API 24 or newer; install Android SDK Platform 36.
- JDK 17 for this checkout's Gradle build.
- The source-install recipe below uses Gradle 8.13, Android Gradle Plugin 8.13.2 and Kotlin 2.2.0, the known-good checkout toolchain. The checked-in wrapper selects Gradle for SDK development; an existing app keeps its own wrapper.
- An existing Android Studio Kotlin project, such as Empty Views Activity or Empty Activity with Compose. Keep its existing UI dependencies and theme.

Install platforms through [SDK Manager](https://developer.android.com/studio/intro/update#sdk-manager), then select JDK 17 under Android Studio's Gradle settings ([instructions](https://developer.android.com/build/jdks#gradle-jdk-configuration-in-android-studio)). For terminal builds, set `JAVA_HOME` to that JDK and `ANDROID_HOME` to Studio's Android SDK Location. Use `gradlew.bat` on Windows.

## 2. Add the source library to your existing app

The SDK is not published to Maven. Include its library module from a local checkout; do not open a second app project or copy individual Kotlin files.

Example locations:

```text
workspace/
├── sdk-checkout/sdk/android/library/
└── MyApp/
    ├── settings.gradle.kts
    ├── build.gradle.kts
    └── app/build.gradle.kts
```

In **MyApp/settings.gradle.kts**, append:

```kotlin
include(":feedbackSdk")
project(":feedbackSdk").projectDir = file("../sdk-checkout/sdk/android/library")
```

Replace that relative path with the real library directory. Existing plugin repositories must include `google()`, `mavenCentral()` and `gradlePluginPortal()`; dependency repositories need `google()` and `mavenCentral()`.

The library uses the host build's Android/Kotlin plugins. In **MyApp/build.gradle.kts**, ensure these are available. The example versions match this checkout:

```kotlin
plugins {
    id("com.android.library") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.0" apply false
}
```

Merge missing declarations into the existing block; do not duplicate plugins already supplied through aliases/version catalogs. The library and application Android plugins must use the same AGP version. Other toolchain combinations are not covered by this checkout's standalone validation; check compatibility before changing an existing app's versions.

In **MyApp/app/build.gradle.kts**, add the dependency and ensure `minSdk >= 24` and `compileSdk >= 36`:

```kotlin
dependencies {
    implementation(project(":feedbackSdk"))
}
```

Sync Project with Gradle Files. This builds the complete library module, including its manifest and resources, alongside your app.

## 3. Initialize one Application-owned client

An Application survives Activity recreation. Keep one client there rather than recreating it with each screen or Compose recomposition.

Create **app/src/main/java/com/example/myapp/FeedbackApplication.kt**; replace the package consistently with your app's namespace:

```kotlin
package com.example.myapp

import android.app.Application
import dev.feedback.sdk.FeedbackClient
import dev.feedback.sdk.FeedbackDeliveryConfiguration

class FeedbackApplication : Application() {
    lateinit var feedback: FeedbackClient
        private set
    override fun onCreate() {
        super.onCreate()
        feedback = FeedbackClient(this, delivery = FeedbackDeliveryConfiguration(
            baseUrl = "https://your-api.example.com",
            projectId = "your-project-uuid",
            triggerId = "your-trigger-uuid",
            publishableKey = "your-publishable-project-key",
        ))
    }
}
```

Add `android:name="com.example.myapp.FeedbackApplication"` to the existing `<application>` element in **app/src/main/AndroidManifest.xml**. If you already have an Application subclass, merge the property and initialization into it instead.

Replace all four service placeholders. Initialization starts a configuration request automatically; no local shake or screenshot preference is needed.

### Backend configuration and delivery

The initialization above uses built-in delivery. The service must return configuration from:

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

`type` must be `form` or `event`; the three booleans are required. `shortcut` is for web. Events ignore shake/shortcut; their screenshots still follow `screenshotEnabled`. Invalid types/settings/versions leave a new client unavailable. `invoke` waits for initial loading. `refreshConfiguration { result -> ... }` reloads settings; simultaneous callers share a request and callbacks run on the main thread. The form-only `open` method requires successful loading first.

Settings stay in memory until refresh or destruction, with no polling or disk cache. Failed refreshes preserve the last valid settings; disabling or changing type cancels active work. Changes are not pushed instantly.

POST report JSON to **the exact GET URL**, with `Content-Type: application/json` and `X-Feedback-Key`. An image first requests a ticket at the URL's `/uploads` child, uploads PNG bytes to the returned storage URL without the key, then POSTs metadata and `uploadId` to the trigger URL. Acceptance requires `{ receipt: { eventId, reportId, receivedAt } }` with the matching report ID; the service must deduplicate retries. There are no `/configuration` or `/events` suffixes, and the old `formId` setting is removed.

Connect/read timeouts default to 15,000/30,000 ms, including configuration; override `connectTimeoutMillis` and `readTimeoutMillis` if needed. An image over 8 MiB preserves a form for removal/retry; an event can retry with capture disabled. There is no persistent queue or automatic background retry.

## 4. Open it from your Activity

For a complete one-button Views screen, **app/src/main/java/com/example/myapp/MainActivity.kt** can contain:

```kotlin
package com.example.myapp

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.Toast

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val feedback = (application as FeedbackApplication).feedback
        setContentView(Button(this).apply {
            text = "Send feedback"
            setOnClickListener {
                feedback.invoke(mapOf("source" to "feedback-button"), activity = this@MainActivity) { result ->
                    if (result.isFailure) {
                        Toast.makeText(this@MainActivity, "Feedback unavailable. Try again.", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        })
    }
}
```

Keep your existing launcher registration and theme. For an existing Views layout, copy the button's listener instead of replacing the screen.

For **Compose**, retain your generated `ComponentActivity`. Inside its `onCreate`, use your existing `setContent`/theme with this button. Imports are `androidx.activity.compose.setContent`, `androidx.compose.material3.Button` and `androidx.compose.material3.Text`:

```kotlin
val feedback = (application as FeedbackApplication).feedback
setContent {
    Button(onClick = {
        feedback.invoke(activity = this@MainActivity) { result ->
            // Show your app's error message if result.isFailure.
        }
    }) {
        Text("Send feedback")
    }
}
```

A form needs an attached, visible and focused Activity. `result.getOrNull()?.status` is `presented`, `alreadyOpen` or `submitted`; only `submitted` confirms acceptance and includes `reportId`. A form result returns after presentation, before the user submits. `isOpen` reports an active form, and another invocation keeps its original data/options. A second call during an event fails as busy. Presentation can fail if the host leaves the foreground.

`feedback.open(activity)` remains a form-only convenience after configuration has loaded; it reports presentation and rejects an event trigger.

### Send strings, objects or errors

From your own error handler, use `feedback.invoke(error, activity = this) { result -> ... }`, where `error` is the caught Throwable. With backend `type: "event"`, it submits without UI and waits for the handler/service before calling back. An event may omit `activity`; then it sends without an image or window-specific diagnostics. No global exception handler is installed.

Input becomes `report.data` with `type`, JSON-safe `value` and `truncated`. Maps, lists, arrays, JSONObject/JSONArray, scalars, dates, enums and public instance fields are supported. Throwable adds its type, message, up to 50 stack frames, cause and suppressed errors. Private fields, ordinary property getters and custom `toString` are skipped. Pass a map to choose fields from a Kotlin data class. Circular/shared identities use `$ref` paths; special values use `$type` markers. Byte arrays record length only.

Limits are 8 nested levels, 500 nodes, 50 entries per container, 8 KiB strings and a 32 KiB encoded envelope, with a soft 25 ms traversal budget. Custom iterators/error implementations cannot be preempted. Large content sets `truncated: true`. Common credential keys are redacted, but secrets in strings/stacks are not detected. Context retains its stricter JSON rules.

On event delivery failure, `result.exceptionOrNull()` is `FeedbackInvocationException` with `reportId`. Save the input/ID, then explicitly retry using `FeedbackInvocationOptions(reportId = failed.reportId)`; there is no retained event draft. For an oversized event image, also set `screenshotEnabled = false`. Backend screenshot disabling and host privacy restrictions always win. Event capture has no preview or user Submit step. `close()` cancels the current invocation cooperatively.

## 5. Optional context, capture and shake

In an Activity method, obtain `val feedback = (application as FeedbackApplication).feedback`. Then:

```kotlin
feedback.setContext(mapOf("screen" to "checkout", "userId" to "app-user-id"))
feedback.open(this, dev.feedback.sdk.FeedbackOpenOptions(
    context = mapOf("screen" to "settings"),
    screenshotEnabled = false,
))
feedback.setScreenshotEnabled(false)
feedback.setShakeEnabled(false) // Optional host suppression; backend controls normal enablement.
```

Per-open context **replaces** global context. Context accepts strings, booleans, null, finite standard numbers, lists and string-keyed maps, up to 32 levels. Arbitrary objects, byte arrays and non-finite numbers are rejected. Keep context small and exclude secrets; a delivery service may impose additional byte limits.

Context and diagnostics are detached at invocation. In connected mode, the backend controls capture/shake; `FeedbackConfiguration` is still available for app metadata and host privacy restrictions. Its local shake preference is ignored in connected mode. Backend or host capture disabling wins over per-opening enabling. `setShakeEnabled(true)` only removes a host suppression and cannot override the backend.

Global capture disabling removes an active image and drops pending capture results. Re-enabling affects future openings and never restores a discarded image. It cannot recall bytes your handler already copied.

Shake listens only while foregrounded, suppresses triggers while a draft is active and applies a two-second cooldown. Ordinary accelerometer access needs no runtime prompt. If initializing after an Activity already resumed, call `feedback.setHostActivity(this)` from that visible, focused Activity before relying on shake. Code opening needs no separate shake integration.

## 6. Reports, completion, cancellation and lifecycle

| Report field                 | Meaning                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| `type`, `id`, `invokedAt`, `trigger` | Form/event, report UUID, UTC invocation time, invocation method `code` or `shake` |
| `message`, `data`             | Nonempty trimmed form text (empty for events), optional normalized supplied data |
| `app`, `sdk`                 | App ID/version/build and SDK name/version/platform                 |
| `device`, `context`          | Invocation-time diagnostic and custom snapshots                    |
| `screenshot`                 | Optional PNG: `mimeType`, pixel `width`/`height`, `byteSize` and copied `data: ByteArray` |

`report.toJson()` contains metadata and the screenshot descriptor, never binary image bytes. Read/copy `report.screenshot?.data` **before either completion result**; the SDK erases its attempt image afterward, including failure. The original draft image remains available for retry. Copies you make are your responsibility to release.

Call `completion.success()` only after work succeeds; it closes and clears the draft. Call `completion.failure("Try again")` to show a chosen message and retain the text, selected image and ID. Unexpected exceptions show a generic error instead of exposing their details. Completion is safe from any thread; duplicate/late results are ignored. While pending, editing/Submit/removal are disabled and Close remains available. Custom callbacks have no SDK submission timeout.

For backend-free development, replace client initialization with this callback overload. Local mode defaults to screenshots on and shake off; use `FeedbackConfiguration` or setters to change those local defaults:

```kotlin
feedback = FeedbackClient(this) { _, completion ->
    val handler = android.os.Handler(android.os.Looper.getMainLooper())
    val finish = Runnable { completion.failure("Local test failure. Submit to retry.") }
    completion.onCancel { handler.removeCallbacks(finish) }
    handler.postDelayed(finish, 800)
}
```

This local mode always uses the fixed form. The example fails after 800 ms; Close cancels the task. Replace it with your actual asynchronous operation and call success when it finishes. The callback runs on the UI thread: return promptly. A cancellation hook registered after cancellation runs immediately. To combine a custom callback with backend settings, pass `remoteConfiguration = FeedbackDeliveryConfiguration(...)` with the same four service fields instead of `delivery`.

The form is a Dialog in the host Activity and does not pause its timers. A presented draft survives that host's rotation/configuration recreation in memory; backgrounding hides it until the same host resumes. Moving to another Activity cancels the old draft. Process death loses it.

On logout, use `feedback.close()` then `feedback.clearContext()`. To permanently retire the integration, call `feedback.destroy()`; it cancels work and releases lifecycle/sensor listeners. Destroy is terminal. Do not call it from every Activity's `onDestroy`, because rotation also destroys Activities.

## 7. Capture, diagnostics and privacy

Capture begins before the form is added. Its five-second budget drops late results; it cannot interrupt a draw/PNG encoding already running. The PNG's longest edge is capped at 1,600 pixels. API 26+ uses PixelCopy; API 24–25 draws ordinary views. Video, GL/camera surfaces, protected media and other windows may be missing. Capture failure still allows text feedback.

The SDK honors `FLAG_SECURE` and capture disabling, including changes before asynchronous image delivery. It does not record the whole device, import gallery media or automatically detect sensitive text. Disable capture on sensitive screens; users can remove the screenshot before Submit.

Diagnostic fields are optional and preserved across retries:

| Fields                                                                          | Units/meaning                                                                                                                                |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `osName`, `osVersion`, `osApiLevel`, `model`, `manufacturer`                    | Android build/device family metadata                                                                                                         |
| `viewport`, `safeAreaInsets`                                                    | Viewport width/height and top/right/bottom/left in **dp**; viewport scale is density. Insets exclude keyboard and cover system bars/cutouts. |
| `displayWidthPixels`, `displayHeightPixels`, `displayRefreshRateHz`             | Reported display mode pixels/Hz; refresh rate is not measured app FPS                                                                        |
| `language`, `appearance`, `fontScale`, `layoutDirection`                        | App language tag, light/dark, font setting, effective host ltr/rtl                                                                           |
| `memoryTotalBytes`, `memoryAvailableSystemBytes`, `memoryLow`, `processorCount` | Kernel-accessible/system-available RAM bytes, OS pressure flag, available logical processors                                                 |
| `batteryLevel`, `batteryState`, `lowPowerMode`, `thermalState`                  | Charge fraction 0–1, charging/full/unplugged/unknown, saver boolean, API29+ thermal severity category                                        |
| `isInMultiWindowMode`, `isInPictureInPictureMode`                               | Host window-mode booleans                                                                                                                    |
| `networkType`, `networkMetered`, `networkValidated`, `dataSaverEnabled`         | Transport none/wifi/cellular/ethernet/other and OS policy/validation booleans                                                                |

Available RAM includes reclaimable memory; it is not guaranteed allocation headroom or app memory use. Thermal categories are none/light/moderate/severe/critical/emergency/shutdown, not temperatures. Data Saver can be on while this app is exempt. Network validation does not guarantee the service is reachable. Unsupported readings are omitted.

There is no polling, disk-space query, directory scan, speed test or process profiling. No user-assigned device name, persistent ID, SSID, IP, location, timezone, permission inventory, logs, clipboard or account identity is fetched automatically.

The library manifest merges `INTERNET` and `ACCESS_NETWORK_STATE`, both normal permissions without runtime prompts. Native PNGs stay in memory; delivery starts after form Submit or explicit event invocation. Explain collection and update applicable store/privacy disclosures; permission-free access does not waive those obligations.

## 8. SDK development checks and troubleshooting

From the checkout's **sdk/android** directory:

```sh
./gradlew --no-daemon --max-workers=2 :library:testDebugUnitTest :library:lintRelease :library:assembleRelease
```

The library is `library/build/outputs/aar/library-release.aar`; an AAR is not an installable app. For SDK instrumentation development, the internal `example` module hosts the tests: with a connected development device, run `./gradlew --no-daemon --max-workers=2 :example:connectedDebugAndroidTest`. Test-only AndroidX dependencies are not library runtime dependencies.

| Problem                                          | Check                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| JDK/SDK build error                              | Select JDK17, install Platform36 and check `JAVA_HOME`/`ANDROID_HOME`.               |
| Missing `:feedbackSdk` or Kotlin/plugin conflict | Check the library path, repository settings and single matching plugin declarations. |
| Application cast fails                           | Register/merge the Application subclass and use your actual package/class names.     |
| Form does not open                               | Use a live focused Activity; inspect the presentation callback error.                |
| Submit stays pending                             | Finish the callback with success/failure; register cancellation for your operation.  |
| Missing screenshot or shake                      | Check capture flags/limits, foreground host and accelerometer availability.          |
| Context rejected                                 | Use supported JSON-safe values and nesting; do not pass arbitrary objects.           |

The [report contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) is supplementary protocol reference; the usage above does not depend on another app or guide.
