# React Native feedback SDK

`@feedback-sdk/react-native` opens a native form with a message field, an optional removable screenshot, Submit and Close. Open it from code or enable shake. Swift/Kotlin own the UI, capture and diagnostics; your app chooses an asynchronous submission handler or built-in delivery.

This version is unpublished. Install its local npm tarball. The installed package contains the native implementation and needs no sibling SDK checkout. Its only runtime requirements are its React and React Native peers.

## 1. Requirements

| Part | Requirement |
| --- | --- |
| React Native | `>=0.86.3 <0.87`, New Architecture only; development baseline `0.86.3` |
| React | `^19.2.3`, using the version paired with your React Native host |
| iOS | iOS 15.1+; macOS with Xcode/CocoaPods; a scene-based host with one foreground key window |
| Android | API 24+; compile SDK 36 and JDK 17, plus your React Native host's build tooling |
| SDK checkout | Node.js 26 and npm for the packaging/development commands below |

Install this SDK into an existing native React Native app. It must be compiled into the native binary; Metro refresh alone cannot install Swift/Kotlin. Expo Go is unsupported. An Expo app needs its own native build, with a React Native version in the peer range above. Its platform minimums may be higher than the SDK's.

iOS opening currently requires a foreground `UIWindowScene`. A scene-less AppDelegate-only host is unsupported. Android opening requires a foreground Activity. Web builds use a separate web SDK.

## 2. Pack and install

In this repository's SDK directory:

```sh
cd sdk/react-native
npm ci
npm pack
```

This creates `feedback-sdk-react-native-0.1.0.tgz`. Packing stages the canonical Swift/Kotlin sources and builds JavaScript/types; retain `sdk/ios` and `sdk/android` while building from this checkout. Consumers only need the resulting tarball.

In a separate terminal, install it from **your app directory**:

```sh
cd '/absolute/path/to/your-app'
npm install '/absolute/path/to/feedback-sdk-react-native-0.1.0.tgz'
```

Replace both absolute paths. Use the packed `.tgz` so the SDK's development dependencies and another React installation are not linked into your app.

For iOS, install pods in your app:

```sh
cd ios
bundle exec pod install
cd ..
```

Use `pod install` if your project does not use Bundler. Rebuild and launch with your app's normal native build commands. For an Expo native project, use `npx expo run:android` or `npx expo run:ios`.

Autolinking adds the native module. React Native Codegen generates bindings from the shipped interface during the build. Do not install the standalone Swift/Kotlin SDK again. Rebuild after every SDK update that changes native code.

## 3. Initialize once in `App.tsx`

This complete screen opens feedback without a backend. Its handler accepts and discards each report locally; it uploads and stores nothing. Replace that handler with your own awaited operation or the direct-delivery configuration below to collect feedback.

```tsx
import React, { useEffect, useState } from 'react';
import { Button, Text, View } from 'react-native';
import Feedback from '@feedback-sdk/react-native';

export default function App() {
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('Initializing feedback…');

  useEffect(() => {
    let active = true;
    setReady(false);
    void Feedback.initialize({
      screenshotEnabled: true,
      shakeEnabled: false,
      onSubmit: async (_report, { signal }) => {
        if (signal.aborted) throw new Error('Submission cancelled');
        if (active) setStatus('Accepted locally; nothing uploaded.');
      },
    }).then(() => {
      if (active) { setReady(true); setStatus('Ready'); }
    }).catch(() => {
      if (active) setStatus('Could not initialize feedback.');
    });
    return () => {
      active = false;
      void Feedback.shutdown().catch(() => {});
    };
  }, []);

  const open = () => {
    void Feedback.open().catch(() => setStatus('Could not open feedback.'));
  };
  return <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16 }}>
    <Text>{status}</Text>
    <Button title="Send feedback" disabled={!ready} onPress={open} />
  </View>;
}
```

Keep one initialization owner near the app root. Await initialization before other operations. Lifecycle transitions are serialized, including React StrictMode's setup/cleanup/setup. A second initialization while already initialized rejects; intentionally restart with `await Feedback.shutdown()` before initializing again. Operations reject while a transition is pending.

## 4. Open and configure feedback

After initialization, call this from a button or another app action:

```ts
const result = await Feedback.open({
  context: { screen: 'Checkout' },
  screenshotEnabled: true,
});
// 'presented' or 'alreadyOpen'; this is not a submission receipt.
```

Omit the options for the defaults. An active draft returns `alreadyOpen` and ignores new opening options. A new draft copies its context; per-opening context replaces the configured context completely.

| Method | Effect |
| --- | --- |
| `replaceContext({ userId: 'app-supplied-id' })` | Replace context for future openings |
| `clearContext()` | Clear context for future openings |
| `setScreenshotEnabled(false)` | Disable capture globally and discard an active image |
| `setShakeEnabled(true)` | Enable shake; iOS also requires motion forwarding below |
| `close()` | Discard the active draft and cancel pending submission |
| `shutdown()` | Release native client/listeners; later initialization is allowed |

Call these as `await Feedback.method(...)`. Context accepts plain JSON objects/arrays, strings, finite numbers, booleans and null; its root must be an object. Cycles, class instances, functions and undefined are rejected. Limits are 20 nesting levels and 64 KiB of UTF-8 JSON. Later caller mutations do not change an opening snapshot. On logout, close the existing draft before clearing identity: `await Feedback.close(); await Feedback.clearContext();`.

Initialization also accepts `context`, `appId`, `appVersion` and `appBuild`. App metadata defaults to the native bundle/package. Global capture disabling wins over per-opening enabling; enabling later does not restore a discarded image.

## 5. Optional shake integration

Shake defaults to disabled. Android starts foreground accelerometer tracking after `setShakeEnabled(true)` and needs no motion hook. iOS needs explicit UIKit forwarding, followed by the same JavaScript call. Both platforms suppress triggers while feedback is open and apply a two-second cooldown.

If your existing SceneDelegate owns window creation, import `FeedbackSDK` and replace only its window constructor, retaining the existing React Native root setup:

```swift
import FeedbackSDK

// In the existing scene setup, using its UIWindowScene:
window = FeedbackSDKWindow(windowScene: windowScene)
```

For an existing custom `UIWindow` subclass, keep that class and forward motion instead:

```swift
override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
  super.motionEnded(motion, with: event)
  if motion == .motionShake { FeedbackSDKWindow.forwardShake(in: self) }
}
```

For a host that creates its scene window internally, including Expo, forward through its existing root view controller. If that controller is a plain `UIViewController`, define:

```swift
import UIKit
import FeedbackSDK

final class FeedbackMotionViewController: UIViewController {
  override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
    super.motionEnded(motion, with: event)
    if motion == .motionShake, let window = view.window {
      FeedbackSDKWindow.forwardShake(in: window)
    }
  }
}
```

In your existing React Native factory delegate, return it from the public factory hook:

```swift
override func createRootViewController() -> UIViewController {
  FeedbackMotionViewController()
}
```

If the host already uses a custom controller, add the forwarding override there rather than replacing its behavior. Keep scene creation and React Native startup intact. Use one forwarding path, do not swizzle responders, and do not claim first-responder focus. Preserve native edits when regenerating an Expo project's native directories.

React Native's development menu can also respond to shake. Reserve that gesture in your host's debug configuration. Where the iOS React Native factory is created, before startup:

```swift
#if DEBUG
factory.devMenuConfiguration = RCTDevMenuConfiguration(
  devMenuEnabled: true, shakeGestureEnabled: false, keyboardShortcutsEnabled: true)
#endif
```

For Android, configure the existing `reactHost` during native application startup:

```kotlin
if (BuildConfig.DEBUG) {
  reactHost.setDevMenuConfiguration(com.facebook.react.devsupport.DevMenuConfiguration(
    devMenuEnabled = true, shakeGestureEnabled = false, keyboardShortcutsEnabled = true))
}
```

UIKit's responder chain controls motion delivery; check the optional gesture on your intended devices.

## 6. Handle submission and screenshots

`onSubmit(report, { signal })` must return a Promise. Return/resolve after your work succeeds; throw/reject on failure. Failure shows a generic error and preserves the draft for retry. Private handler error details are not shown. While submitting, editing, Submit and image removal are disabled; Close remains available.

| Report field | Meaning |
| --- | --- |
| `id` | Draft UUID, stable across retries; use for backend deduplication |
| `invokedAt`, `trigger` | Opening time and `code`/`shake` for native triggers |
| `message` | Trimmed, nonempty feedback text |
| `app`, `sdk` | App metadata and SDK identity; `sdk.platform` is `react-native` |
| `device`, `context` | Opening diagnostics and your copied custom values |
| `screenshot` | Optional `{ uri, mimeType: 'image/png', width, height, byteSize }` |

The URI is an **app-private temporary file**, not base64 or a public URL. Read/copy it before the handler settles, whether it resolves or rejects. A rejected attempt deletes its file while the native draft may retain its image for retry. Every retry supplies a new URI; never retain an old URI as a durable attachment. Stop reading on cancellation and clean up copies owned by your app. JSON serialization does not upload PNG bytes.

Close, shutdown and native runtime teardown abort `signal`; observe it in pending work, including passing it to `fetch`. Late results are ignored. Cancellation cannot retract a request already accepted by a server. Custom handlers have no SDK-imposed timeout. Drafts are in memory only, with no persistent/offline queue.

## 7. Use built-in delivery

Replace the existing `Feedback.initialize({ ... })` call's options with this delivery configuration, keeping the effect's `.then`, `.catch` and cleanup handling. Do not add another initialization:

```ts
Feedback.initialize({
  delivery: {
    baseUrl: 'https://your-api.example.com',
    projectId: 'your-project-uuid',
    formId: 'your-form-uuid',
    publishableKey: 'your-publishable-project-key',
    timeoutMs: 30_000,
  },
})
```

Exactly one submission mode is required. Supply a deployed compatible service and explicitly issued project/form/key values. The service must implement `/v1/sdk/projects/{projectId}/forms/{formId}/uploads` and `/events`: text-only feedback posts an event; image feedback obtains a presigned multipart upload, uploads the file, then finalizes the event. Success requires `{ receipt: { eventId, reportId, receivedAt } }` with a matching report ID. The project key is sent to the API in `X-Feedback-Key`, never to storage.

The per-request timeout defaults to 30 seconds, including JSON response reading. Direct delivery rejects images above 8 MiB before upload and permits retry after image removal. The private file remains available until the delivery handler settles. Keys are publishable; app IDs and diagnostics do not authenticate app ownership. The server enforces acceptance and abuse limits.

## 8. Capture, diagnostics and privacy

Capture starts before the form appears and has a five-second waiting budget. Missing, protected or unsupported content produces text-only feedback. iOS capture limits the longest edge to 1440 PNG pixels; Android uses 1600. Android honors `FLAG_SECURE`. Native screenshots are not automatically redacted; disable capture before opening feedback on a sensitive screen. Users can remove the screenshot before Submit.

Diagnostics are a best-effort opening snapshot, retained on retry. Missing readings are omitted. The native collectors include OS/model, viewport/language, battery/network, RAM/processor count, power/thermal state, appearance/layout and display information. iOS adds content-size category, locale and path capability flags; Android adds API level, font scale, multiwindow/Picture-in-Picture and network/data-saver hints. Network readings do not prove Internet reachability.

`memoryAvailableAppBytes` on iOS is app allocation headroom; Android's `memoryAvailableSystemBytes` is available system memory. `memoryTotalBytes` is physical RAM on iOS and kernel-accessible RAM on Android. Neither available-memory value measures app usage. Disk space and device uptime are omitted. Viewport dimensions and nested `safeAreaInsets` use iOS points or Android dp; display and screenshot dimensions use pixels. Screenshot scaling can make these differ.

The SDK does not collect personal device names, persistent device IDs, SSIDs, location, contacts, clipboard, request/console histories or logged-in identity. Add a user ID only through deliberate context. No runtime permission prompts are requested. The package includes an iOS privacy manifest and Android network-state/Internet declarations; review your app's disclosures for its actual data use.

## 9. SDK development and troubleshooting

From `sdk/react-native`, use `npm run build`, `npm test` and `npm run codegen` to check TypeScript, protocol/delivery behavior and native bindings. Run `npm pack` after changes to regenerate the distributable, reinstall it in your app and rebuild native code. `native/` is generated staging material; edit canonical `sdk/ios` or `sdk/android` sources when developing their implementation.

| Symptom | Action |
| --- | --- |
| Native module unavailable | Check peer versions/New Architecture, install pods and rebuild; Expo Go cannot load it |
| Invalid hook call / duplicate React | Install the tarball instead of linking the SDK development directory |
| Already initialized / initialize-before-use | Keep one owner, await initialization and avoid pending lifecycle transitions |
| iOS cannot open | Ensure one foreground scene/key window and a visible root controller |
| Shake does nothing or opens two interfaces | Install one iOS forwarding hook, enable SDK shake and reserve the developer-menu gesture |
| Image URI disappeared after rejection | Consume inside the attempt; use the fresh URI supplied on retry |
| Old user context after logout | Close the existing draft, then clear/replace future context |
| Native diagnostic changes are missing | Repack/reinstall and rebuild; JavaScript refresh cannot replace native collectors |
