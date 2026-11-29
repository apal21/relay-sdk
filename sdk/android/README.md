# Android feedback SDK

Version 0.1.0 opens a native form with feedback text, an optional automatic screenshot that the user can remove, Submit and Close. Open it from code or opt into foreground shake. The form uses Android Views and works over a Views or Compose host.

Choose a custom submission callback or built-in HTTP delivery. The local callback below works without a backend. Direct delivery needs a compatible deployed API, project/form IDs and a publishable key. A package ID is metadata, not proof of an authentic app installation.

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

class FeedbackApplication : Application() {
    lateinit var feedback: FeedbackClient
        private set
    var lastReportJson: String? = null
        private set

    override fun onCreate() {
        super.onCreate()
        feedback = FeedbackClient(this) { report, completion ->
            lastReportJson = report.toJson().toString(2)
            completion.success() // Accepted locally; nothing was uploaded.
        }
    }
}
```

Add `android:name="com.example.myapp.FeedbackApplication"` to the existing `<application>` element in **app/src/main/AndroidManifest.xml**. If you already have an Application subclass, merge the property and initialization into it instead.

The callback runs on the UI thread. Start real asynchronous work there and return promptly; do not block it with networking or disk I/O. The example stores only metadata in memory, available in the debugger until process death.

### Built-in delivery instead

Replace the initialization above with this block and import `dev.feedback.sdk.FeedbackDeliveryConfiguration`:

```kotlin
feedback = FeedbackClient(
    this,
    delivery = FeedbackDeliveryConfiguration(
        baseUrl = "https://your-api.example.com",
        projectId = "your-project-uuid",
        formId = "your-form-uuid",
        publishableKey = "your-publishable-project-key",
    ),
)
```

Use the actual API base URL and issued values. This overload replaces the callback. It uses platform networking, sends PNG bytes directly to the signed S3 destination, then submits metadata and verifies the receipt. Connect/read timeouts default to 15,000/30,000 ms; override `connectTimeoutMillis` and `readTimeoutMillis` if needed. Images over 8 MiB produce a removal/retry error. There is no persistent queue or automatic background retry.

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
                feedback.open(this@MainActivity) { result ->
                    result.exceptionOrNull()?.let {
                        Toast.makeText(this@MainActivity, "Could not open feedback", Toast.LENGTH_SHORT).show()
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
    Button(onClick = { feedback.open(this@MainActivity) }) {
        Text("Send feedback")
    }
}
```

The invoking Activity must be attached, visible and focused. The trailing callback reports **presentation**, not submission. `isOpen` reports an active draft; another `open` reuses it. Presentation can fail if the host leaves the foreground before capture/presentation finishes.

## 5. Optional context, capture and shake

In an Activity method, obtain `val feedback = (application as FeedbackApplication).feedback`. Then:

```kotlin
feedback.setContext(mapOf("screen" to "checkout", "userId" to "app-user-id"))
feedback.open(this, dev.feedback.sdk.FeedbackOpenOptions(
    context = mapOf("screen" to "settings"),
    screenshotEnabled = false,
))
feedback.setScreenshotEnabled(false)
feedback.setShakeEnabled(true)
```

Per-open context **replaces** global context. Context accepts strings, booleans, null, finite standard numbers, lists and string-keyed maps, up to 32 levels. Arbitrary objects, byte arrays and non-finite numbers are rejected. Keep context small and exclude secrets; a delivery service may impose additional byte limits.

Context and diagnostics are detached at invocation; later settings do not rewrite an active draft. Capture defaults to enabled; shake defaults to disabled. Initial settings and optional app metadata overrides can also be passed through `FeedbackConfiguration(appId, appVersion, appBuild, context, screenshotEnabled, shakeEnabled)` as the constructor's `configuration` argument, using named arguments as needed.

Global capture disabling removes an active image and drops pending capture results. Re-enabling affects future openings and never restores a discarded image. It cannot recall bytes your handler already copied.

Shake listens only while foregrounded, suppresses triggers while a draft is active and applies a two-second cooldown. Ordinary accelerometer access needs no runtime prompt. If initializing after an Activity already resumed, call `feedback.setHostActivity(this)` from that visible, focused Activity before relying on shake. Code opening needs no separate shake integration.

## 6. Reports, completion, cancellation and lifecycle

| Report field                 | Meaning                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| `id`, `invokedAt`, `trigger` | Stable draft UUID, UTC ISO-8601 invocation time, `code` or `shake` |
| `message`                    | Trimmed, nonempty feedback                                         |
| `app`, `sdk`                 | App ID/version/build and SDK name/version/platform                 |
| `device`, `context`          | Invocation-time diagnostic and custom snapshots                    |
| `screenshot`                 | Optional PNG: `mimeType`, pixel `width`/`height`, `byteSize` and copied `data: ByteArray` |

`report.toJson()` contains metadata and the screenshot descriptor, never binary image bytes. Read/copy `report.screenshot?.data` **before either completion result**; the SDK erases its attempt image afterward, including failure. The original draft image remains available for retry. Copies you make are your responsibility to release.

Call `completion.success()` only after work succeeds; it closes and clears the draft. Call `completion.failure("Try again")` to show an error and retain the text, selected image and ID. Completion is safe from any thread; duplicate/late results are ignored. While pending, editing/Submit/removal are disabled and Close remains available. Custom callbacks have no SDK submission timeout.

For a working local delay/cancellation example, replace the original callback body with:

```kotlin
lastReportJson = report.toJson().toString(2)
val handler = android.os.Handler(android.os.Looper.getMainLooper())
val finish = Runnable { completion.failure("Local test failure. Submit to retry.") }
completion.onCancel { handler.removeCallbacks(finish) }
handler.postDelayed(finish, 800)
```

This fails locally after 800 ms; Close cancels the pending task. Replace that task with your actual operation and call success when it finishes. A cancellation hook registered after cancellation runs immediately.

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

The library manifest merges `INTERNET` and `ACCESS_NETWORK_STATE`, both normal permissions without runtime prompts. Native PNGs stay in memory; built-in delivery transmits only after Submit. Explain collection to users and update applicable store/privacy disclosures; permission-free access does not waive those obligations.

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
