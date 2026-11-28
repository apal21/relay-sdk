# React Native feedback SDK

Open a native feedback form from a React Native app. The form contains a message field, an optional screenshot that the user can remove, Submit, and Close. You can open it from code or opt into shake detection.

Choose a custom asynchronous callback or built-in delivery. A local callback works immediately without a backend. Built-in delivery sends directly to a compatible feedback API and private S3 storage, using a publishable key; it requires a deployed service with issued project and form IDs. There is no persistent submission queue. Server implementation is outside this repository.

The package has a small JavaScript API around the existing Swift and Kotlin implementations. Native code owns the form, capture, and diagnostics; JavaScript owns your submission callback. The npm package adds no runtime dependencies beyond its React/React Native peers.

## Requirements

| Part | Current requirement |
| --- | --- |
| React Native | Supported peer range `>=0.86.3 <0.87`; tested baseline `0.86.3` |
| React | `^19.2.3`, paired with your React Native/Expo version; tested with `19.2.3` and `19.3.0` |
| Architecture | New Architecture; the legacy architecture is unsupported |
| iOS | iOS 15.1 or later; macOS, Xcode, and CocoaPods to build locally |
| Android | Android API 24 or later; compile SDK 36, Build-Tools 36.0.0, NDK 27.1.12297006, CMake 3.22.1, and JDK 17 in the checked hosts |
| Checkout tools | Node 24.15 or a newer compatible 24.x release and npm 12 were used for local development |

Use the [React Native 0.86 environment guide](https://reactnative.dev/docs/0.86/set-up-your-environment) to configure a native build environment. The [Expo test app guide](../../test-apps/expo/README.md) links the first-time Android Studio, Xcode, simulator, and CocoaPods setup steps.

This SDK must be compiled into your app's **native binary**. Installing JavaScript or refreshing Metro alone cannot add its Swift/Kotlin code. Expo Go does not contain this module; use a locally built Expo app or a compatible bare React Native app.

## Try the test app first

The recommended starting point is the one [Expo test app](../../test-apps/expo/README.md) for both Android and iOS. That Expo host targets iOS 16.4 or later; the SDK's bare-app minimum remains 15.1. From the repository root:

```sh
cd test-apps/expo
npm run setup
npm run android
```

For iOS, use `npm run ios -- --device 'iPhone 18 Pro'`, replacing the simulator name if needed. Setup packs the local SDK and installs that tarball into the test app. The guide covers running Metro in a second terminal, choosing a device, and avoiding an Expo Go launch.

The test app has local success, fail-once/retry, and wait-for-cancellation modes. It needs no server or account. The retained [bare React Native CLI example](example/README.md) is a secondary integration reference.

## Install into your own app

### 1. Build the local package

From the repository root, enter the **SDK directory**:

```sh
cd sdk/react-native
npm ci
npm pack
```

`npm pack` runs the package's build step and copies the canonical sibling Swift/Kotlin sources into the distribution. It creates `feedback-sdk-react-native-0.1.0.tgz` in this directory. Keep the repository's sibling `sdk/ios` and `sdk/android` folders present while packing.

### 2. Install the tarball from your app directory

Open a terminal in **your app**, not the SDK, and install the generated file:

```sh
cd '/absolute/path/to/your-react-native-app'
npm install '/absolute/path/to/this-repository/sdk/react-native/feedback-sdk-react-native-0.1.0.tgz'
```

Both absolute paths above are placeholders: replace them with the actual app and repository locations. A relative package path is resolved from your app directory. For example, the repository's `test-apps/expo` app uses `../../sdk/react-native/feedback-sdk-react-native-0.1.0.tgz`.

Use the `.tgz` rather than linking the SDK source directory with `file:` or `npm link`. The tarball excludes the SDK's development `node_modules`, which contain their own React installation. This avoids accidentally loading two copies of React in your app.

### 3. Rebuild the native app

For a bare iOS app, install pods from your app's `ios` folder:

```sh
cd ios
pod install
cd ..
```

Use `bundle exec pod install` instead if that is your app's existing Bundler workflow. Then rebuild with your app's normal Android/iOS commands. An Expo app uses `npx expo run:android` or `npx expo run:ios`.

**Autolinking** finds the installed package and adds its native module to the app build. **Codegen** reads the shipped TypeScript native interface and generates the matching native bindings during that build. Do not copy a custom bridge or add the standalone Swift/Kotlin SDK a second time. A native rebuild is required after installing or changing the SDK.

## Initialize with a working local callback

Use one owner near your app root. This complete `App.tsx` example logs report metadata, accepts submissions locally, and enables Open only after initialization. It does not require an existing submission function or service.

```tsx
import React, { useEffect, useRef, useState } from 'react';
import { Button, Text, View } from 'react-native';
import Feedback from '@feedback-sdk/react-native';

export default function App() {
  const initialization = useRef<Promise<void> | null>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('Initializing feedback…');

  useEffect(() => {
    const api = Feedback;
    let active = true;
    setReady(false);
    setStatus('Initializing feedback…');
    const start = api.initialize({
      context: { screen: 'Example' },
      screenshotEnabled: true,
      shakeEnabled: false,
      onSubmit: async (report, { signal }) => {
        if (signal.aborted) throw new Error('Submission cancelled');
        const { screenshot, ...metadata } = report;
        console.log('Accepted locally', {
          ...metadata,
          screenshot: screenshot ? {
            mimeType: screenshot.mimeType,
            width: screenshot.width,
            height: screenshot.height,
          } : undefined,
        });
        if (active) setStatus('Feedback accepted locally.');
        // An async function returns a Promise; resolving it accepts the report.
      },
    });
    initialization.current = start;
    void start.then(() => {
      if (active) { setReady(true); setStatus('Ready'); }
    }).catch(error => {
      if (active) setStatus(String(error));
    });

    return () => {
      active = false;
      if (initialization.current === start) initialization.current = null;
      void api.shutdown().catch(error => console.warn('Feedback shutdown', error));
    };
  }, []);

  const openFeedback = () => {
    const start = initialization.current;
    if (!start) return;
    void start.then(() => Feedback.open())
      .catch(error => console.warn('Feedback could not open', error));
  };

  return <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16 }}>
    <Text>{status}</Text>
    <Button title='Open feedback' disabled={!ready} onPress={openFeedback} />
  </View>;
}
```

In callback mode, `onSubmit` must return a Promise. The `async` handler above fulfills that contract and succeeds immediately after logging. You may replace its body with custom delivery and await that work, or replace `onSubmit` with built-in delivery as below.

### Direct backend delivery

Inside the same initialization effect, replace the callback configuration with:

```ts
const start = api.initialize({
  delivery: {
    baseUrl: 'https://your-api.example.com',
    projectId: 'your-project-uuid',
    formId: 'your-form-uuid',
    publishableKey: 'your-publishable-project-key',
  },
});
```

Replace the values with a deployed service and explicitly created project, form and key. Keep the effect's readiness and cleanup logic. Do not also supply `onSubmit`: initialization requires exactly one mode. Direct delivery waits for all image-upload and finalization steps before the native temporary file can be released. See [the shared delivery guide](../README.md#10-configure-direct-delivery).

The effect captures the API instance for cleanup, including Fast Refresh. The SDK orders initialization and shutdown, so React StrictMode's setup/cleanup/setup cycle is supported. Initialize once per active app lifetime. Calling `initialize` again while already initialized rejects; call and await `shutdown` before an intentional restart. Other operations reject while initialization or shutdown is pending.

## Open from code

After initialization:

```ts
const result = await Feedback.open();
// result is 'presented' or 'alreadyOpen'.
```

This reports presentation status, not submission success or completion of the presentation animation. Wait for the user to submit; `onSubmit` receives that report.

To configure a **new** draft for one opening:

```ts
await Feedback.open({
  context: { screen: 'Checkout', orderId: 'app-provided-id' },
  screenshotEnabled: false,
});
```

If a form is already open, `open` returns `alreadyOpen` and keeps that draft; new options are not applied to it. Per-opening context replaces the configured context for the new draft. Calling `open` twice in sequence does not create two independent forms.

## Optional settings

All methods below return Promises. Call them after initialization.

| Call | Effect |
| --- | --- |
| `Feedback.replaceContext({ userId: 'app-provided-id' })` | Replaces the context used for future drafts |
| `Feedback.clearContext()` | Clears the context used for future drafts |
| `Feedback.setScreenshotEnabled(false)` | Disables capture globally and removes an active draft's image; enabling again does not restore that discarded image |
| `Feedback.setShakeEnabled(true)` | Enables the optional native shake trigger; iOS also needs the hook below |
| `Feedback.close()` | Closes an active form and cancels its pending submission |
| `Feedback.shutdown()` | Releases the client/listeners and cancels pending work; a later `initialize` is allowed |

Context is copied when passed in and when opening a draft. Its root must be a plain object; nested values may be plain objects, arrays, strings, finite numbers, booleans, or null. Cycles, class instances, functions, and undefined are unsupported. Limits are 20 nested levels and 64 KiB of UTF-8 JSON.

An existing draft keeps its context snapshot. For logout, close that draft before clearing identity:

```ts
await Feedback.close();
await Feedback.clearContext();
```

Initialization also accepts optional `appId`, `appVersion`, and `appBuild` strings. By default these come from the native app. They are report metadata, not authentication credentials. A global screenshot disable takes priority over a per-opening enable.

### Enable shake on iOS

Code opening needs no native host edits. Shake uses explicit UIKit motion forwarding. In a bare app's existing AppDelegate, import `FeedbackSDK` and change only the window constructor, keeping the existing React Native factory/startup code:

```swift
import FeedbackSDK

// Where your AppDelegate already creates its window:
window = FeedbackSDKWindow(frame: UIScreen.main.bounds)
```

If your app instead creates its window in a SceneDelegate, use:

```swift
window = FeedbackSDKWindow(windowScene: windowScene)
```

If you already have a custom UIWindow subclass, forward its event instead of replacing that subclass:

```swift
override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
  super.motionEnded(motion, with: event)
  if motion == .motionShake {
    FeedbackSDKWindow.forwardShake(in: self)
  }
}
```

Do not take or change first-responder focus for this integration. Programmatic opening requires one foreground key window; ambiguous multiple-window hosts are rejected. Shake uses the window where it originated.

React Native's developer menu can also listen for shake. Reserve the gesture for feedback to avoid opening both interfaces. For an iOS RN 0.86 factory, configure this before starting React Native:

```swift
#if DEBUG
factory.devMenuConfiguration = RCTDevMenuConfiguration(
  devMenuEnabled: true, shakeGestureEnabled: false, keyboardShortcutsEnabled: true)
#endif
```

Android's foreground accelerometer tracking needs no window hook. Its development-menu equivalent is `ReactHost.setDevMenuConfiguration` with `shakeGestureEnabled = false`; keep its other menu controls enabled. The [test app config plugin](../../test-apps/expo/plugins/with-feedback-shake.js) shows both supported RN APIs.

For **Expo**, use the [local test app's plugin](../../test-apps/expo/README.md#ios-shake-and-scene-support) as the integration reference. Expo 57's scene delegate creates its own window, so the plugin leaves that lifecycle intact and forwards motion through a plain root-controller subclass. It does not replace a scene window, swizzle responders, or claim first-responder focus. Review this fixture-specific hook before adding packages that provide a custom root controller.

Both native implementations suppress duplicate triggers and use a two-second shake cooldown. Physical-device shake delivery still needs a check on your intended devices.

## Reports and the asynchronous submission contract

`onSubmit(report, { signal })` receives the public [FeedbackReport type](lib/types.d.ts). The main fields are:

| Field | Meaning |
| --- | --- |
| `id` | Stable report ID, retained across retries; use it for host-side deduplication |
| `invokedAt`, `trigger` | Initial invocation time and how the draft was opened; RN currently opens by code or shake |
| `message` | The user's feedback text |
| `app`, `sdk` | Native app metadata and SDK metadata; `sdk.platform` is `react-native` |
| `device` | Available native diagnostics; unavailable readings are omitted |
| `context` | The app-provided context snapshot for this draft |
| `screenshot` | Optional PNG descriptor: `uri`, `mimeType`, `width`, `height` and `byteSize` |

Do not assume the same `sdk.name` on both native platforms. Native viewport measurements use points/dp, while screenshot dimensions describe PNG pixels; the capture may be scaled down.

The screenshot URI points to an **app-private temporary file**, not base64. Read or copy it while that submission attempt is active, **before the handler settles**, whether it resolves or rejects. A rejected attempt deletes its temporary file even though the native draft and preview remain for retry. A retry gets a new temporary URI. Do not save the old URI as a durable attachment reference. Stop reading/copying when `signal` is aborted, and clean up any copies your own code creates.

- **Resolve the Promise:** the SDK accepts the attempt and closes the form.
- **Reject the Promise:** the SDK shows a generic error and retains the draft/report ID for retry. Private host error details are not displayed.
- **Close, shutdown, or native runtime teardown:** `signal` is aborted and late results are ignored. Your operation must honor that signal; the SDK cannot retract a request already sent or stop code that ignores cancellation.

Custom callbacks have no SDK-imposed submission timeout. Built-in delivery uses `delivery.timeoutMs`, defaulting to 30,000 milliseconds per HTTP request. There is no offline queue. The Expo host's pending mode demonstrates a cancellable local Promise without requiring a network service.

Removing a screenshot excludes it from the submitted report. Capture is best effort: secure/protected surfaces or some media/system content can be unavailable, in which case the form still opens for text feedback. Native screenshots are not automatically redacted; disable capture before opening a sensitive screen.

Diagnostics are limited to available OS/version, coarse model/manufacturer, viewport/orientation/language, battery, and coarse network type. The SDK does not collect personal device names, device IDs, SSID, location, contacts, clipboard contents, or a logged-in identity. Supply any user ID explicitly through context.

## Verify and troubleshoot

From the SDK directory, development checks are `npm run build`, `npm test`, and `npm run codegen`. `npm run test:ios-bridge` runs the isolated native bridge fixture; set `FEEDBACK_IOS_DESTINATION` if its default simulator is unavailable. See [the verification record](../VALIDATION.md) for exact test coverage, platform baselines, limitations, and measured app-size impact.

| Symptom | Check |
| --- | --- |
| Native module unavailable / Expo Go error | Install the `.tgz`, install iOS pods, and rebuild the native app; JavaScript refresh alone is insufficient |
| Duplicate React / invalid hook call | Install the packed tarball, not a symlink to the SDK development folder |
| Already initialized | Use one lifecycle owner and clean it up with `shutdown`; do not initialize on every render |
| Initialize-before-use error | Await initialization and avoid operations during a pending lifecycle transition |
| Screenshot URI disappeared after failure | This is per-attempt cleanup; consume it inside the handler and use the new URI on retry |
| Old user context remains visible after logout | Close the existing draft, then clear/replace context for future drafts |
| Shake opens the developer menu | Reserve that gesture using your host's development-menu configuration and install the iOS motion hook |
| Blank emulator startup | Check Metro/native logs and host/guest resources; the Expo guide records the settings verified locally |

`native/` is generated package material. When developing the underlying implementation, edit the canonical sibling iOS/Android SDKs and pack again. The installed tarball already includes their required sources and does not need sibling checkouts.
