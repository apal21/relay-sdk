# Android feedback SDK

## 1. What it does today

Version 0.1.0 opens a native Android feedback form with a text field, an optional automatic screenshot, **Remove screenshot**, **Submit**, **Close**, and submission status. Open it from code or enable the optional shake trigger. It uses Android's own controls and Kotlin's standard library; it adds no UI kit or third-party HTTP library.

Choose a custom `onSubmit` callback or built-in delivery. The working local example below accepts a report into memory, so **you can try the form without a backend**. Built-in delivery sends directly to this project's API and private S3 storage using platform networking. App developers do not need their own backend. There is no persistent upload queue.

Direct delivery requires a compatible deployed service and issued project/form IDs and a publishable key. Server implementation is outside this repository. A publishable key grants submission access only; an app/package ID remains metadata, not authentication.

This guide calls the repository checkout—the folder containing `sdk/` and `test-apps/`—`<repo>`.

## 2. Requirements and Android Studio setup

| Item | This checkout uses |
| --- | --- |
| Device or emulator | Android 7.0 / API 24 or newer |
| Build platform | Android SDK Platform 36 |
| Java Development Kit (JDK) | 17 |
| Gradle | 8.13, through the checked-in wrapper |
| Android Gradle Plugin (AGP) | 8.13.2 |
| Kotlin plugin | 2.2.0 |

The **Android SDK** contains the platform/build tools. The **JDK** runs the Java-based build tools on your computer; it is separate from the Android version on a device. You do not need to install Gradle separately: `./gradlew` selects the pinned version.

1. Install Android Studio and open **Tools → SDK Manager**. Install **Android SDK Platform 36**, Build Tools, Platform Tools and, if needed, Android Emulator. Note the **Android SDK Location** at the top. See the official [SDK Manager instructions](https://developer.android.com/studio/intro/update#sdk-manager).
2. In Android Studio's settings, find **Build, Execution, Deployment → Build Tools → Gradle** and select an installed **JDK 17** for Gradle. Use its add/download JDK option if 17 is not installed. This selects the build JDK; you do not need to change Studio's own runtime. See [Gradle JDK configuration](https://developer.android.com/build/jdks#gradle-jdk-configuration-in-android-studio).
3. For terminal builds on macOS, set the same JDK and the SDK directory. **Working directory: any directory**, in the terminal you will use for the build:

```sh
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$JAVA_HOME/bin/java" -version
```

`JAVA_HOME` must point to the installed JDK 17. `ANDROID_HOME` must match Studio's SDK Location; replace the example if yours is elsewhere. These exports affect only this terminal session. On Linux/Windows, use your installed JDK/SDK paths; on Windows, run `gradlew.bat` instead of `./gradlew`.

An emulator is enough to begin; a physical device, signing account and backend credentials are not required. For this repository's local mobile testing, use **one mobile emulator at a time**, with **3 GB RAM and automatic graphics** for Android. Detailed emulator and device-selection steps are in the test-app guide below.

## 3. Try the included test app first

The [standalone Android test app](../../test-apps/android/README.md) already initializes the SDK and shows report metadata.

1. **Working directory: `<repo>`.** In Android Studio, open the `test-apps/android` folder.
2. Start one Android emulator, select the **app** run configuration and click **Run**.
3. Use **Open feedback**, the screenshot/shake switches and the success/fail-once/wait handler modes. The form and all callbacks work locally. No report is uploaded.

The test app links `sdk/android/library` directly. No package publishing, copied SDK source or backend setup is needed. Follow its README for terminal build/install commands.

## 4. Install it in your own app

An **Activity** is an Android screen and the window that will host the form. An **Application** is an app-wide object that survives Activity recreation, such as rotation. Keep one `FeedbackClient` in your Application or another equally long-lived owner.

The snippets below use this directory layout:

```text
workspace/
├── cmdh/                 # <repo>, this checkout
│   └── sdk/android/library/
└── MyApp/                # <app-root>, your Android project
    ├── settings.gradle.kts
    └── app/
```

If your checkout has another name/location, adjust only the SDK `projectDir` path. The example package is `com.example.myapp`; replace it consistently if your app uses another package. For an existing app, merge the relevant entries into its files and preserve its other configuration.

1. **Working directory: `<app-root>`. File: `settings.gradle.kts`.** Add the SDK project and make the standard repositories available:

```kotlin
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "MyApp"
include(":app", ":feedbackSdk")
project(":feedbackSdk").projectDir = file("../cmdh/sdk/android/library")
```

2. **Working directory: `<app-root>`. File: `build.gradle.kts`.** These are the plugin versions used by the local projects:

```kotlin
plugins {
    id("com.android.application") version "8.13.2" apply false
    id("com.android.library") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.0" apply false
}
```

Keep one declaration per plugin. If your project uses version-catalog aliases, update those existing version entries instead of adding a second declaration.

3. **Working directory: `<app-root>`. File: `gradle/wrapper/gradle-wrapper.properties`.** Use the checked-in Gradle 8.13 wrapper settings. These two values must agree:

```properties
distributionUrl=https\://services.gradle.org/distributions/gradle-8.13-bin.zip
distributionSha256Sum=20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78
```

The repository's `sdk/android/gradlew`, `gradlew.bat` and `gradle/wrapper/` provide a complete wrapper if you are creating a project from scratch.

4. **Working directory: `<app-root>`. File: `app/build.gradle.kts`.** A minimal app module can use:

```kotlin
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "com.example.myapp"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.example.myapp"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies { implementation(project(":feedbackSdk")) }
```

5. In Android Studio, choose **Sync Project with Gradle Files**. The dependency now builds the canonical SDK source alongside your app. No Maven credentials or SDK project key are needed.

## 5. Initialize a client with a working local handler

**Working directory: `<app-root>`. File: `app/src/main/java/com/example/myapp/FeedbackApplication.kt`.** Create this Application class. If your app already has one, add the client/property and initialization to that class instead of registering another Application.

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
            // A complete local handler: keep metadata in memory, then finish.
            lastReportJson = report.toJson().toString(2)
            completion.success()
        }
    }
}
```

`onSubmit` runs on the main/UI thread. An **asynchronous callback** starts work that finishes later, returns promptly, and calls `completion` when that work finishes. The local handler above finishes immediately; it does not claim to upload anything. The delayed example in section 8 demonstrates waiting, failure and cancellation without adding a networking library.

`lastReportJson` exists only in memory and resets when the process ends. Inspect it in your debugger, or use the included test app, which displays that JSON on screen.

## 6. Open feedback from a button

### Optional: use built-in delivery instead of the local callback

For a deployed service, replace the `FeedbackClient` initialization in `FeedbackApplication` with the following. Add `import dev.feedback.sdk.FeedbackDeliveryConfiguration` to that file:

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

Replace the values with the API base URL and the identifiers/key created explicitly by an Admin. Keep the Application-owned client. This overload replaces the callback; it does not invoke a second delivery path. The same `open`, context, capture and shake methods work in either mode.

The delivery configuration has `connectTimeoutMillis` (15,000 by default) and `readTimeoutMillis` (30,000 by default). These do not affect custom callbacks. An image over 8 MiB produces an actionable Remove-screenshot error and preserves the draft. See [the shared delivery guide](../README.md#10-configure-direct-delivery).

### Connect your button

1. **Working directory: `<app-root>`. File: `app/src/main/java/com/example/myapp/MainActivity.kt`.** This complete screen uses the Application-owned client:

```kotlin
package com.example.myapp

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.Toast

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as FeedbackApplication
        setContentView(Button(this).apply {
            text = "Send feedback"
            setOnClickListener {
                app.feedback.open(this@MainActivity) { result ->
                    result.exceptionOrNull()?.let { error ->
                        Toast.makeText(app, error.message ?: "Could not open feedback", Toast.LENGTH_LONG).show()
                    }
                }
            }
        })
    }
}
```

2. **Working directory: `<app-root>`. File: `app/src/main/AndroidManifest.xml`.** Register the Application and, for this minimal example, its launcher Activity. Merge these names into your existing manifest if you already have a launcher:

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:name="com.example.myapp.FeedbackApplication"
        android:label="My app"
        android:theme="@android:style/Theme.Material.Light.NoActionBar">
        <activity android:name="com.example.myapp.MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
```

3. **Working directory: `<app-root>`.** Run your app with Android Studio, or build its APK:

```sh
./gradlew --no-daemon --max-workers=2 :app:assembleDebug
```

Tap the button while the Activity is visible and focused. The trailing `open` callback reports **presentation**, not submission. The separate `onSubmit` handler reports the eventual submission result. Calling `open` again while a draft is active reuses that draft.

## 7. Add optional context, capture settings and shake

The following Kotlin snippets belong in an Activity method or button listener in the example above, where `app` is the `FeedbackApplication`. **Working directory: `<app-root>`; file: your Activity.**

### Context

Add your own JSON-safe values before opening:

```kotlin
app.feedback.setContext(mapOf("screen" to "checkout", "userId" to "demo-user"))
```

Context is copied at invocation; later updates do not change an active draft. On logout, close any draft that contains the previous user's context, then clear values for future openings:

```kotlin
app.feedback.close()
app.feedback.clearContext()
```

This keeps the client available for later feedback.

For one opening, add `import dev.feedback.sdk.FeedbackOpenOptions` and use:

```kotlin
app.feedback.open(this@MainActivity, FeedbackOpenOptions(
    context = mapOf("screen" to "settings"),
    screenshotEnabled = false,
))
```

A per-open context **replaces** the configured context; it does not merge with it. Context accepts strings, booleans, null, standard finite numbers (`Byte`, `Short`, `Int`, `Long`, `Float`, `Double`), lists and string-keyed maps. Objects such as `Uri`, `ByteArray`, `BigDecimal` and nesting beyond 32 levels are rejected. There is no configured context byte-size limit; send a small set of useful values and avoid secrets.

### Screenshot settings

Screenshots are enabled by default. Disable globally before a sensitive flow:

```kotlin
app.feedback.setScreenshotEnabled(false)
```

Later, `app.feedback.setScreenshotEnabled(true)` enables capture for future openings. Global disabling wins over per-open options, removes an active image and ignores pending image results. Re-enabling does not restore an image already discarded. It cannot recall image data your handler has already copied.

### Shake

Shake is disabled by default. Enable it with:

```kotlin
app.feedback.setShakeEnabled(true)
// Later, to disable it: app.feedback.setShakeEnabled(false)
```

The Application initialization above lets the SDK track Activity lifecycle automatically. It listens only in the foreground, suppresses triggers while a draft is active and uses a two-second cooldown. Ordinary accelerometer access needs no motion permission prompt. A device without an accelerometer can still use code/button opening.

If you create the client later, after an Activity has already resumed, seed its host from a visible, focused Activity before using shake:

```kotlin
app.feedback.setHostActivity(this@MainActivity)
```

Do this from a visible button/window-focus context, not a background Activity. No shake integration is needed for ordinary code opening.

## 8. Understand reports, retries, cancellation and cleanup

### Report contents

The full shape is in the [shared contract](../CONTRACT.md) and [Kotlin model definitions](library/src/main/java/dev/feedback/sdk/FeedbackModels.kt).

| Field | Meaning |
| --- | --- |
| `id` | UUID for one draft; stays the same across retries |
| `invokedAt` | UTC ISO-8601 time recorded when opening |
| `trigger` | `code` or `shake` for native Android |
| `message` | Trimmed, nonempty feedback text |
| `app` | Package ID plus available version/build; configuration can override them |
| `sdk` | SDK name, version and platform |
| `device` | Invocation-time diagnostic allowlist described below |
| `context` | Detached custom context for this opening |
| `screenshot` | Optional PNG bytes plus pixel `width`, `height` and `mimeType` |

`report.toJson()` includes metadata and the optional screenshot descriptor, **never image bytes**. Native PNG bytes are available from `report.screenshot?.data` as a `ByteArray`; each read returns a copy. If your handler needs them, read/copy them **before calling either `success()` or `failure()`**. The SDK clears its attempt image when that attempt ends. Do not retain the report expecting to read the SDK's image later.

### Complete once, when the work actually finishes

| Host call | SDK behavior |
| --- | --- |
| `completion.success()` | Closes the form and discards its draft |
| `completion.failure("Your message")` | Shows that message and keeps the draft available for retry |
| `completion.onCancel { ... }` | Registers cooperative cleanup when the draft is closed or client destroyed |

Completion may be called from any thread. Duplicate/late results are ignored. A cancellation hook registered after cancellation runs immediately. The SDK does not impose a submission timeout.

While submitting, text editing, Submit and Remove screenshot are disabled. Close remains available. Failure preserves the message, remaining screenshot and report ID; a new opening after close gets a new ID. Your eventual delivery system can use `report.id` to deduplicate retries.

To connect an existing delivery/storage system later, start its work in `onSubmit`, call `success()` only after it finishes successfully, call `failure(message)` when it fails, and register cancellation for that operation. You can keep using the local handler while deciding on delivery; building a backend is not a prerequisite.

### Working delayed failure/retry example

**Working directory: `<app-root>`. File: `FeedbackApplication.kt`.** Inside `onCreate`, after `super.onCreate()`, replace the previous `feedback = FeedbackClient(...)` initialization with this block. It uses the `lastReportJson` property already defined above and needs no additional imports:

```kotlin
val handler = android.os.Handler(android.os.Looper.getMainLooper())
var previousReportId: String? = null
var attempts = 0

feedback = FeedbackClient(this) { report, completion ->
    lastReportJson = report.toJson().toString(2)
    if (previousReportId != report.id) {
        previousReportId = report.id
        attempts = 0
    }
    val attempt = ++attempts
    val deliver = Runnable {
        if (attempt == 1) completion.failure("Local test failure. Tap Submit to retry.")
        else completion.success()
    }
    completion.onCancel { handler.removeCallbacks(deliver) }
    handler.postDelayed(deliver, 800)
}
```

The first attempt fails locally; retry succeeds with the same UUID. A new report resets the counter. Close during the delay removes the pending Runnable. The included test app also has a **Wait until Close cancels** mode, which deliberately stays pending until you close it.

### Lifecycle and cleanup

The form is a Dialog in the invoking Activity, so it does not pause that Activity or its timers. It hides when the host pauses and rebinds when the same host resumes. Once presented, its in-memory draft survives that host's configuration recreation, including rotation. If recreation redirects to another Activity, the old draft is canceled. If the invoking host leaves the foreground before presentation completes, opening fails. Process death discards the draft; there is no persistent queue or screenshot history.

**Working directory: `<app-root>`; inside a method with the Application instance `app`:**

```kotlin
app.feedback.close() // Discard just the active draft; the client can open again.
// When permanently retiring the integration: app.feedback.destroy()
```

`destroy()` is terminal: it cancels pending work, releases callbacks/images and unregisters lifecycle/sensor listeners. Create a new client if you need feedback again afterward. Do not call it from every Activity's `onDestroy`: rotation destroys an Activity while the Application and draft are still needed. On logout, use the `close()` then `clearContext()` sequence above rather than permanently disabling the client.

### Capture limits and privacy

- Capture starts from the invoking Activity's window before SDK UI is added. It is best effort, with a five-second capture budget; late results are ignored and text-only feedback still works.
- The budget does not forcibly interrupt an Android draw, PixelCopy operation or PNG encoding already in progress; their late results are discarded.
- The PNG's longest edge is capped at **1,600 pixels**. This is separate from `device.viewport`, whose dimensions are in density-independent pixels (dp), with display scale/density reported separately.
- API 26+ uses `PixelCopy`; errors omit the image. API 24–25 draws ordinary views and can miss separate hardware surfaces. Video, camera/GL surfaces, other dialogs/windows and protected media are outside the capture guarantee.
- Android's `FLAG_SECURE` and capture disabling are honored, including changes before asynchronous image delivery. There is no whole-device recording, gallery import or automatic native sensitive-text detection. Disable capture on sensitive screens; the user can remove an image before submitting.
- Diagnostic fields are Android OS/version, model/manufacturer, viewport/density/orientation, app language, available battery level/state and coarse network type. Unavailable optional readings are omitted. No user-assigned device name, persistent device ID, SSID, IP, location, timezone, logs, clipboard or account identity is read automatically.
- The library declares `ACCESS_NETWORK_STATE` for coarse diagnostics and `INTERNET` for direct delivery. Both are normal permissions without a runtime prompt. Local callbacks need not make network requests. The native SDK keeps PNGs in memory rather than writing image files; built-in delivery sends them only after Submit. Your app should explain the feedback collection to its users.

## 9. Verify and troubleshoot

For reproducible checks, measured app sizes and coverage limits, read [VALIDATION.md](../VALIDATION.md). Build success alone does not prove every device's capture or physical shake behavior.

For SDK development, **working directory: `<repo>/sdk/android`**:

```sh
./gradlew --no-daemon --max-workers=2 :library:testDebugUnitTest :library:lint :library:assembleRelease
```

The AAR is written to `library/build/outputs/aar/library-release.aar`. An AAR is a library, not an installable app; use the test app's APK to try it. AndroidX test dependencies in the development projects are not library runtime dependencies.

| Symptom | Check |
| --- | --- |
| Java 17 error or `JAVA_HOME` missing | Select JDK 17 for both Android Studio's Gradle settings and your terminal. `java_home -v 17` fails if 17 is not installed. |
| `SDK location not found` or Platform 36 missing | Check SDK Manager's SDK Location and install Platform 36. Set `ANDROID_HOME` to that directory or let Studio create ignored `local.properties`. |
| Project `:feedbackSdk` not found | Add it in `settings.gradle.kts`; make `projectDir` point to the real `sdk/android/library` directory relative to your project root. |
| Incompatible Kotlin metadata | Check the Kotlin plugin/toolchain against the versions shown in section 2. |
| Context validation throws | Use the JSON-safe types in section 7. `open`/`setContext` can reject invalid context before presentation. |
| Form does not open | Call from a live, attached, visible and focused Activity. The Application is the client owner, not a UI host. Check the presentation callback's error. |
| Submit stays pending | The local/real handler has not called `success()` or `failure()`. Close can still cancel. The test app's wait mode does this intentionally. |
| No screenshot | Check the global/per-open setting, secure-window flag and capture limits. Image failure does not block text feedback. |
| No shake | Enable it, keep the app foregrounded and use a device/sensor sequence with enough acceleration. A simple emulator rotation may not create a shake. |
| Emulator/app is slow or stuck | Run one mobile emulator at a time. For the local Android setup use 3 GB RAM and automatic graphics; see the test-app guide. |
| More than one device selected | Set `ANDROID_SERIAL` or use `adb -s SERIAL`; the test-app guide shows both install and launch commands. |
