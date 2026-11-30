# Native Android test app

A Kotlin/Views host for the local SDK source. All controls belong to this app; Relay adds no Activity or screen. Requires API 24+ (Android 7) on the target, JDK 17, Android Studio, Platform 36 and Build-Tools 36.0.0. Start the [local endpoint](../server/README.md) first and use synthetic data.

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

Keep the local URL and relay `contact`. Apply connection binds the selected relay; choose JSON data and Send. Switching relay replaces the client and clears retry state. Try the error, circular-object and string samples, then read accepted records at [/_test/submissions](http://127.0.0.1:8787/_test/submissions). One `send` call automatically detects exact JSON, errors/circular objects and multipart input.

Try the multipart sample and inspect its attachment metadata/hash. Test `fail-once`, `wait` and, with replay off, `upload-fail`. SDK options are local; there are no settings requests. Retry preserves original input, destination, options and submission ID. Cancel ends pending work. A fresh send gets a fresh ID; Connect replaces the client.

Enable Record local replay, enter auto or fixed 1–10 FPS, then Apply connection. Move or scroll before Send. Replay keeps at most 10 seconds and replaces PNG capture; API 26+ (Android 8) and an available H.264 encoder are required for video; ordinary sends still support API 24+. Clear history and Destroy recorder are separate controls. Inspect replay separately from the event receipt. The fixture reports pending/ready/omitted states; a failed media request can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Use replay-upload-fail or replay-complete-fail to exercise background media failure.

With replay off, omit Activity to test data-only sending. Secure window prevents new screenshot/replay capture; restore it afterward. Set/Clear/non-finite context controls test strict context replacement; invalid input must retain the previous valid value.

Follow [TESTING.md](../TESTING.md) for expected outcomes and lifecycle checks. The SDK should not open a screen; this app owns the form.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Java/SDK not found | Check exports, Studio's Gradle JDK and SDK Manager's actual paths. |
| Several/offline devices | Select one serial and wait for its home screen. |
| Local server unreachable | Start it and repeat adb reverse for the selected device. |
| Emulator stalls | Run one runtime, allow about 3 GB guest RAM and use automatic graphics on this Mac. |
| No image | Check local restrictions, Secure window, API level and replay omission reason. |
| Send stays pending | The wait fixture delays acceptance for 30 seconds; cancel to test cleanup. |

The current replay revision has compilation checks only; its runtime cases are deferred. See [verification](../../sdk/VALIDATION.md).

For integration into your own Views/Compose app, use the [Kotlin SDK guide](../../sdk/android/README.md). Test-app total size is not the SDK's incremental Release size.
