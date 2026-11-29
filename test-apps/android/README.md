# Standalone Android test app

This is a small Kotlin app for trying the current SDK without a backend. An **Activity** is its visible Android screen; an **Application** owns one app-wide SDK client. The SDK opens its own native feedback form over the Activity.

The app links `../../sdk/android/library` directly as a Gradle project. It has no copied SDK/AAR, third-party UI framework, media or bundled fonts. A local callback—a function invoked on Submit—simulates success, failure or work that finishes later. Nothing is uploaded by this test app. The SDK also supports [direct backend delivery](../../sdk/android/README.md#backend-configuration-and-delivery), which loads backend settings and is not configured here.

Here, `<repo>` means the checkout folder containing `sdk/` and `test-apps/`.

## 1. Requirements

- Android Studio, **JDK 17**, and **Android SDK Platform 36**.
- A device or emulator running **Android 7.0 / API 24+**. An emulator is enough. No physical device, Play Console account or backend credentials are required.
- The included wrapper uses **Gradle 8.13**, **Android Gradle Plugin (AGP) 8.13.2** and **Kotlin 2.2.0**. You do not need a separate Gradle installation.
- The first build needs internet access to the Gradle, Google and Maven Central repositories.

The **JDK** is the Java Development Kit used to run the build tools. The **Android SDK** is the separate folder containing Android platforms and tools.

In Android Studio, open **Tools → SDK Manager**, install Platform 36, Build Tools, Platform Tools and Android Emulator, and note the **Android SDK Location**. Set the project's **Gradle JDK** to an installed JDK 17 under **Settings → Build, Execution, Deployment → Build Tools → Gradle**. Studio can add/download a JDK there. See the official [SDK Manager](https://developer.android.com/studio/intro/update#sdk-manager) and [Gradle JDK](https://developer.android.com/build/jdks#gradle-jdk-configuration-in-android-studio) guides.

Run **one mobile emulator at a time**. This repository's Android setup was used with **3 GB RAM (3072 MB) and automatic graphics**. Close iOS simulators while using Android to avoid competing for memory.

## 2. Install the local project

1. **Working directory: `<repo>`.** In Android Studio choose **Open** and select `test-apps/android`, then let Gradle sync. Select the **app** run configuration.
2. For a terminal build on macOS, **working directory: `<repo>`**:

```sh
cd test-apps/android
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
"$JAVA_HOME/bin/java" -version
./gradlew --no-daemon --max-workers=2 :app:assembleDebug
```

`JAVA_HOME` selects the installed JDK used by terminal builds. `ANDROID_HOME` is the SDK directory, not the Android Studio app. Replace its example value if SDK Manager shows another location. The exports apply to this terminal only; repeat them in a new terminal. Studio uses its own Gradle JDK selection, so configure both.

On Linux/Windows use your own installed JDK/SDK paths; Windows uses `gradlew.bat`. If macOS reports no matching JDK, install/select JDK 17 before running the command again.

The built app is `app/build/outputs/apk/debug/app-debug.apk`. Its debug signing key is created/used locally by Android's build tools; no key, publishing account or secret needs to be added to this repository.

## 3. Run it

### Android Studio

1. Open **View → Tool Windows → Device Manager**, create a phone emulator and install a system image compatible with your computer, or choose an existing emulator. On Apple Silicon choose an ARM64 image. The official [Device Manager guide](https://developer.android.com/studio/run/managing-avds) shows the controls.
2. Use **3 GB RAM** and **Automatic** graphics for the local emulator, and start only that mobile emulator.
3. With **app** selected, choose the running device and click **Run**. No APK signing/publishing setup is required for this debug run.

### Terminal

1. Start an existing emulator. **Working directory: `<repo>/test-apps/android`**, with `ANDROID_HOME` set as above:

```sh
"$ANDROID_HOME/emulator/emulator" -list-avds
```

Choose a name from that output. For example, if it is `Pixel_10`:

```sh
# Working directory: <repo>/test-apps/android
"$ANDROID_HOME/emulator/emulator" -avd Pixel_10 -memory 3072 -gpu auto
```

`Pixel_10` is an example name, not a required device. Keep the emulator running. Use another terminal for the following commands and repeat the JDK/SDK exports there if needed.

2. **Working directory: `<repo>/test-apps/android`.** List connected devices:

```sh
"$ANDROID_HOME/platform-tools/adb" devices -l
```

Pick a serial from the output. With multiple devices, `ANDROID_SERIAL` makes the target explicit. Replace `emulator-5554` below with your serial:

```sh
# Working directory: <repo>/test-apps/android
export ANDROID_SERIAL=emulator-5554
"$ANDROID_HOME/platform-tools/adb" -s "$ANDROID_SERIAL" install -r app/build/outputs/apk/debug/app-debug.apk
"$ANDROID_HOME/platform-tools/adb" -s "$ANDROID_SERIAL" shell am start -n dev.feedback.testapp.android/.MainActivity
```

The package is `dev.feedback.testapp.android`; its launcher is `dev.feedback.testapp.android.MainActivity`. A physical device is optional. If you choose one, enable USB debugging and approve Android's computer connection prompt, then select its serial in the same way.

## 4. Try the feedback flows

1. Leave **Include automatic screenshot** on and choose **Success after 0.8 seconds**. Tap **Open feedback**, enter a message, optionally remove the screenshot and tap **Submit**. The local callback finishes and closes the form.
2. Choose **Fail once per report, then succeed**. Submit a new report. The first attempt shows an error; Submit again to succeed. Inspect the last report's JSON to see that the UUID stays the same for the retry. A new report starts the fail-once counter again.
3. Choose **Wait until Close cancels**. Submit, then tap **Close** while it is pending. The status confirms cancellation; no later result is delivered.
4. Turn the screenshot switch off before opening again. The form should still accept text without an image. This is a global SDK setting, so it also applies to shake-triggered forms.
5. Optionally enable **Open on shake (foreground only)**. Shake a foreground device with an accelerometer. Button opening works without a sensor; an emulator may need a deliberate acceleration sequence rather than a simple rotation.

The last-report panel shows metadata JSON: message, ID, trigger, app/device details, custom context and an optional screenshot descriptor. The panel contains no PNG data; the SDK form still shows its screenshot preview. This host does not log or save PNG files. Test state is in memory and resets when the process ends.

The device object now includes supported RAM, battery-saver, thermal, display/inset, appearance/font and network-restriction readings. Change system appearance or font size and open a new report to compare snapshots. Thermal state requires API 29+; missing fields are expected when a service is unavailable. No storage query or new permission is added. The [field reference](../../sdk/CONTRACT.md#4-device-information-and-units) explains units and the difference between system RAM and app memory usage.

The SDK's `onSubmit` callback runs on the UI thread. Success and fail-once modes simulate asynchronous work with a cancellable 0.8-second timer, calling `completion.success()` or `completion.failure(message)` when the local operation finishes. Wait mode schedules no timer and deliberately leaves completion pending. `completion.onCancel { ... }` removes any scheduled timer and updates the status. These local modes need no backend. Use either a custom callback or the SDK's separate direct-delivery initializer for a real integration.

The SDK form remains a Dialog in the same Activity, so the host's timers can keep running. Text editing, Submit and Remove are disabled during submission; Close remains available. The Application owns the client, which lets a draft survive Activity recreation such as rotation. The Activity detaches its display observer on pause; it does not destroy the SDK during rotation.

## 5. Update the SDK and rebuild

1. Edit the canonical source under `<repo>/sdk/android/library`. The dependency in this project's `settings.gradle.kts` points there directly.
2. **Working directory: `<repo>/test-apps/android`**, with the same JDK/SDK exports:

```sh
./gradlew --no-daemon --max-workers=2 :app:assembleDebug
```

3. Reinstall and launch the new APK using section 3, or use Android Studio **Run**. No SDK packing, copied AAR or npm setup step is needed.

Generated files are ignored. The linked SDK's build outputs go into this project's `build/feedback-sdk`, leaving its source tree unchanged. There is no separate backend configuration to refresh.

For the public Kotlin API, context rules, capture limits and privacy behavior, read the [Android SDK guide](../../sdk/android/README.md). For recorded checks and measured app-size differences, read [VALIDATION.md](../../sdk/VALIDATION.md). A debug test APK's total size is not the SDK's incremental release-app size.

## 6. Troubleshoot

| Problem | What to do |
| --- | --- |
| Java 17 required / no matching JDK | Install/select JDK 17, set Studio's Gradle JDK, and check `"$JAVA_HOME/bin/java" -version` in your terminal. |
| `SDK location not found` | Use SDK Manager's actual SDK Location for `ANDROID_HOME`, or let Studio create ignored `local.properties`. |
| Platform 36 missing | Install **Android SDK Platform 36** in SDK Manager, then sync/build again. The device itself only needs API 24+. |
| No runnable Activity/configuration | Open `test-apps/android` and choose the **app** module, rather than opening the SDK library folder by itself. |
| `Permission denied: ./gradlew` | Working directory `<repo>/test-apps/android`: run `chmod +x gradlew`, then retry the build. |
| Several devices / wrong target | Run `adb devices -l`, choose a serial and use `ANDROID_SERIAL` plus `adb -s` as shown above. |
| Device says `offline` | Wait for the emulator to reach its home screen and recheck `adb devices -l`. |
| Device says `unauthorized` | For an optional physical device, unlock it and approve its USB debugging connection. An emulator avoids that physical-device setup. |
| App/emulator stalls | Run one mobile emulator at a time, close iOS simulators and use 3 GB RAM with `-gpu auto`. |
| Submit never finishes | The wait mode intentionally stays pending. Use Close, or select a success/fail-once mode before opening a new report. |
| No screenshot | Check the screenshot switch. Capture can fail or be excluded by secure-window/media limitations; text-only submission still works. |
| Shake does not open the form | Enable it, keep the app foregrounded and use an accelerometer/acceleration sequence with sufficient force. Try the button to check the basic flow. |
| SDK changes are not visible | Rebuild this app, reinstall the APK and launch again. The native library is compiled into the app; changing source alone does not change an already installed APK. |
