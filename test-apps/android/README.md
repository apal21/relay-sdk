# Native Android test app

A Kotlin/Views host for the local SDK source. All controls belong to this app; Relay adds no Activity or screen. Requires API 24+ (Android 7) on the target, JDK 17, Android Studio, Platform 36 and Build-Tools 36.0.0. Use synthetic data. Start the [local endpoint](../server/README.md) for delivery tests; local video preview does not require it.

This contributor host uses source modules because the standalone Android packages are not published yet. To test the published React Native package on Android, use the [Expo app](../expo/README.md).

## 1. Configure tools

Open `test-apps/android` in Android Studio and let it sync. Select JDK 17 as the Gradle JDK. SDK Manager shows the Android SDK path. On macOS the usual Terminal setup is:

```sh
cd "/path/to/relay-sdk/test-apps/android"
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
```

Replace paths for your machine. The included wrapper pins the build tool; do not upgrade it merely to match another project.

## 2. Build and run

Start one emulator, preferably ARM64 on Apple Silicon. Stop any iOS runtime. From the same Terminal:

```sh
"$ANDROID_HOME/platform-tools/adb" devices -l
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
./gradlew --no-daemon --max-workers=2 :app:installDebug
"$ANDROID_HOME/platform-tools/adb" shell am start -n app.feedbackrelay.testapp.android/.MainActivity
```

If several devices exist, choose a serial using `ANDROID_SERIAL` for Gradle and `adb -s SERIAL` for device commands. Repeat forwarding after emulator restart. The debug host permits local HTTP; the SDK does not add a runtime permission prompt.

The app links `../../sdk/android/library` and the optional `../../sdk/android/replay` module directly; no AAR copy, npm install or registry is required. Rebuild/reinstall after SDK edits.

## 3. Exercise the SDK

Keep the local URL and relay `contact`. Apply connection binds the selected relay; choose JSON data and Send. Switching relay replaces the client and clears retry state. Try the error, circular-object and string samples. One `send` call automatically detects exact JSON, errors/circular objects and multipart input.

The screen retains the latest five collected JSON records and delivery status/receipt separately. Send displays the actual captured PNG in an ImageView from the observer's detached ByteArray. A new replay Send starts local video preparation independently of acceptance; same-ID retries keep the original video preview. No second capture or server echo is used. JSON contains descriptors rather than binary/SDK URIs. Media survives delivery failure; absent/prohibited capture shows unavailable. Every sender, including Retry, supplies the observer.

Try the multipart sample and inspect its local file descriptors (name, MIME type and byte size). Test `fail-once`, `wait` and, with replay off, `upload-fail`. SDK options are local; there are no settings requests. Retry preserves original input, destination, options and submission ID. Cancel ends pending work. A fresh send gets a fresh ID; Connect replaces the client.

Enable Record local replay, enter auto or fixed 1–10 FPS, then Apply connection. Move or scroll before Send. Replay keeps at most 10 seconds and replaces PNG capture; API 26+ (Android 8) and an available H.264 encoder are required for video; ordinary sends still support API 24+. Clear history and Destroy recorder are separate controls. Inspect replay separately from the event receipt. The fixture reports pending/ready/omitted states; a failed media request can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Use replay-upload-fail or replay-complete-fail to exercise background media failure.

The Auto/Fixed · N FPS readout refreshes about once per foreground second and shows unavailable when recording is inactive. It reports the selected capture target, not measured encoded/delivered FPS, and is not uploaded.

Use Preview recording after a few seconds of activity to play a local clip without Send; a new replay Send also starts this local preview automatically. It works without the Relay endpoint: no event, receipt or media download is involved. Missing history/unsupported encoding/busy resources show an omission. The app copies the borrowed SDK clip into its own cache before releasing it, and stops/removes the previous copy when playback is replaced, cleared or backgrounded. Battery displays the percentage from the latest collected snapshot, or Unavailable on devices/simulators without a reading.

With replay off, omit Activity to test data-only sending. Secure window prevents new screenshot/replay capture; restore it afterward. Set/Clear/non-finite context controls test strict context replacement; invalid input must retain the previous valid value.

Follow [TESTING.md](../TESTING.md) for expected outcomes and lifecycle checks. The SDK should not open a screen; this app owns the form and preview. For optional remote debugging, open [accepted records](http://127.0.0.1:8787/_test/submissions) manually; the app does not fetch them.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Java/SDK not found | Check exports, Studio's Gradle JDK and SDK Manager's actual paths. |
| Several/offline devices | Select one serial and wait for its home screen. |
| Delivery failed / local server unreachable | Start the fixture on 8787, open its health page and repeat adb reverse. The separate port-8000 backend uses a different contract; a local preview does not confirm acceptance. |
| Emulator stalls | Run one emulator and update Android Emulator/Platform-Tools. Try software graphics if automatic graphics stalls; the recorded Expo run used software graphics. |
| No image | Check local restrictions, Secure window, API level and replay omission reason. |
| Send stays pending | The wait fixture delays acceptance for 30 seconds; cancel to test cleanup. |

This Kotlin host has passed compilation checks; its full current UI/replay suite has not been rerun. The recorded Expo Android results belong to the separate React Native consumer. See [verification](../../sdk/VALIDATION.md) for exact coverage.

For integration into your own Views/Compose app, use the [Kotlin SDK guide](../../sdk/android/README.md). Test-app total size is not the SDK's incremental Release size.
