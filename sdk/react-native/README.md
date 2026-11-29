# React Native feedback SDK

`@feedback-sdk/react-native` follows one backend trigger: `form` opens a message field, optional removable screenshot, Submit and Close; `event` sends supplied data without UI. Swift/Kotlin own UI, capture and diagnostics. Choose an asynchronous submission handler or built-in delivery. Shake applies only to forms.

This version is unpublished. Install its local npm tarball. The installed package contains the native implementation and needs no sibling SDK checkout. Its only runtime requirements are its React and React Native peers.

For agent-assisted integration, explicitly point your coding agent to [AGENTS.md](AGENTS.md), also included in the npm archive. Instructions inside dependencies may not be discovered automatically from your app's working folder.

## 1. Requirements

| Part | Requirement |
| --- | --- |
| React Native | `>=0.86.3 <0.87`, New Architecture only; development baseline `0.86.3` |
| React | `^19.2.3`, using the version paired with your React Native host |
| iOS | iOS 15.1+; macOS with Xcode/CocoaPods; a scene-based host with one foreground key window |
| Android | API 24+; compile SDK 36 and JDK 17, plus your React Native host's build tooling |
| SDK checkout | Node.js 26 and npm for the packaging/development commands below |

Install this SDK into an existing native React Native app. It must be compiled into the native binary; Metro refresh alone cannot install Swift/Kotlin. Expo Go is unsupported. An Expo app needs its own native build, with a React Native version in the peer range above. Its platform minimums may be higher than the SDK's.

iOS form presentation requires a foreground `UIWindowScene`; a scene-less AppDelegate-only host cannot present forms. Android forms require a foreground Activity. Event submission can run without a native UI host, omitting its image/window-specific diagnostics. Web builds use a separate web SDK.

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

This complete screen loads behavior from your backend and submits directly to it. Replace the service URL, project ID, trigger ID and publishable key. One initialization owns one trigger ID; it cannot change per call. No local shake or screenshot preference is needed.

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
      delivery: {
        baseUrl: 'https://your-api.example.com',
        projectId: 'your-project-uuid',
        triggerId: 'your-trigger-uuid',
        publishableKey: 'your-publishable-project-key',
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
    void Feedback.invoke({ source: 'feedback-button' }).then(result => {
      if (result.status === 'submitted') setStatus('Report sent.');
    }).catch(() => setStatus('Feedback unavailable. Try again.'));
  };
  return <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16 }}>
    <Text>{status}</Text>
    <Button title="Send feedback" disabled={!ready} onPress={open} />
  </View>;
}
```

Keep one initialization owner near the app root. Await initialization before other operations. Lifecycle transitions are serialized, including React StrictMode's setup/cleanup/setup. A second initialization while already initialized rejects; intentionally restart with `await Feedback.shutdown()` before initializing again. Operations reject while a transition is pending.

Connected initialization waits for a valid backend configuration before resolving. A failure rejects initialization and permits retry; no automatic trigger is enabled first. Settings are fetched by the canonical Swift/Kotlin SDK, without another configuration library or a JavaScript copy of the parser.

## 4. Open and configure feedback

After initialization, call this from a button or another app action:

```ts
const result = await Feedback.invoke({ source: 'checkout' }, {
  context: { screen: 'Checkout' },
});
// result.status: 'presented', 'alreadyOpen' or 'submitted'.
```

Omit input/options when unnecessary. With a form trigger, the result returns after presentation; the user still must enter text and Submit. With an event trigger, it waits for acceptance and returns `submitted` plus `reportId`, without UI. An open draft returns `alreadyOpen` and keeps its original data/options. A second in-progress event rejects as busy. Per-invocation context replaces configured context completely.

`Feedback.open(options)` remains a form-only convenience returning `'presented'` or `'alreadyOpen'`; it rejects for event triggers.

### Send strings, objects or errors

From your own error handler, call `await Feedback.invoke(error)`. Backend `type: 'event'` submits without a form. No global error listener or automatic error boundary is installed.

JavaScript snapshots input into `report.data = { type, value, truncated }` before crossing the native bridge. Own data properties and available error name/message/stack/cause/code are preserved. Circular/shared identities use `$ref` paths; maps, sets, dates, bigint and special values use `$type` markers. Binary values record byte length only. Ordinary getters, `toJSON` and custom `toString` are skipped. Native error formatting and proxies may still execute host/runtime code. Pass a small plain object for exact control; context keeps its separate strict-JSON rules.

The snapshot stops at 8 nested levels, 500 nodes or 50 entries per container, limits strings to 8 KiB and encoded data to 32 KiB, and checks a soft 25 ms budget. Larger content sets `truncated: true`. Common credential keys are redacted, but secrets inside strings/stacks are not detected. No new runtime library is added.

An event delivery failure throws exported `FeedbackInvocationError` with `reportId`. Save the original input/ID; explicitly retry using `Feedback.invoke(originalInput, { reportId })`. No failed-event draft is retained and nothing retries automatically. An oversized event image can retry with `screenshotEnabled: false` and the same ID. `close()`/`shutdown()` cancels pending work cooperatively. Event screenshots follow the backend flag plus host privacy restrictions; they have no preview or user Submit step.

| Method | Effect |
| --- | --- |
| `replaceContext({ userId: 'app-supplied-id' })` | Replace context for future openings |
| `clearContext()` | Clear context for future openings |
| `setScreenshotEnabled(false)` | Disable capture globally and discard an active image |
| `refreshConfiguration()` | Fetch and apply backend changes |
| `setShakeEnabled(false)` | Temporarily suppress backend-enabled shake at the host |
| `close()` | Discard the active draft or cancel a pending event |
| `shutdown()` | Release native client/listeners; later initialization is allowed |

Call these as `await Feedback.method(...)`. Context accepts plain JSON objects/arrays, strings, finite numbers, booleans and null; its root must be an object. Cycles, class instances, functions and undefined are rejected. Limits are 20 nesting levels and 64 KiB of UTF-8 JSON. Later caller mutations do not change an opening snapshot. On logout, close the existing draft before clearing identity: `await Feedback.close(); await Feedback.clearContext();`.

Initialization also accepts `context`, `appId`, `appVersion` and `appBuild`. App metadata defaults to the native bundle/package. Backend and host capture prohibitions both win over per-opening enabling. `setScreenshotEnabled(true)` only permits the backend setting; it does not restore an image. In connected mode, `setShakeEnabled(true)` only removes a host suppression; it cannot override the backend.

## 5. Optional shake integration

The backend's `shakeEnabled` controls shake. Android starts foreground accelerometer tracking automatically when enabled and needs no motion hook. iOS still needs explicit UIKit forwarding because the backend cannot install a responder hook. Do not call `setShakeEnabled(true)` during normal connected setup. Both platforms suppress triggers while feedback is open and apply a two-second cooldown.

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
| `type`, `id` | Form/event and report UUID; form retries retain it, event retries can explicitly reuse it |
| `invokedAt`, `trigger` | Opening time and `code`/`shake` for native triggers |
| `message`, `data` | Nonempty trimmed form text (empty for events), optional normalized supplied data |
| `app`, `sdk` | App metadata and SDK identity; `sdk.platform` is `react-native` |
| `device`, `context` | Opening diagnostics and your copied custom values |
| `screenshot` | Optional `{ uri, mimeType: 'image/png', width, height, byteSize }` |

The URI is an **app-private temporary file**, not base64 or a public URL. Read/copy it before the handler settles, whether it resolves or rejects. A rejected attempt deletes its file while the native draft may retain its image for retry. Every retry supplies a new URI; never retain an old URI as a durable attachment. Stop reading on cancellation and clean up copies owned by your app. JSON serialization does not upload PNG bytes.

These lifetime rules also apply to event reports. Native submission waits for the JavaScript handler's acknowledgement, including all upload/finalization work, before releasing the temporary image. `trigger` describes the invocation method; configured `triggerId` identifies the backend route.

Close, shutdown and native runtime teardown abort `signal`; observe it in pending work, including passing it to `fetch`. Late results are ignored. Cancellation cannot retract a request already accepted by a server. Custom handlers have no SDK-imposed timeout. Drafts are in memory only, with no persistent/offline queue.

## 7. Use built-in delivery

The initialization above uses built-in delivery. The service must return configuration from this route using the project key:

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

`type` must be `form` or `event`; the three booleans are required. `shortcut` is for web. Events ignore shake/shortcut, while `screenshotEnabled` also controls event/error capture. Unknown types/versions and invalid settings fail initialization. Settings stay in memory until refresh/shutdown, with no polling or disk cache. `refreshConfiguration()` shares concurrent requests and applies changes. A failed refresh preserves the last valid settings; disabling or changing type cancels active work. Changes are not pushed instantly.

Exactly one submission mode is required. POST report JSON to **the exact GET URL**, with `Content-Type: application/json` and `X-Feedback-Key`. An image first requests a ticket at that URL's `/uploads` child, uploads its file to the returned storage URL without the key, then POSTs metadata and `uploadId` to the trigger URL. Success requires `{ receipt: { eventId, reportId, receivedAt } }` with the matching report ID; the service must deduplicate retries. There are no `/configuration` or `/events` suffixes; the old `formId` setting is removed.

For custom submission with backend settings, replace `delivery` with `remoteConfiguration` containing the same values, and supply `onSubmit`. For backend-free development, supply only `onSubmit`; local mode always uses the fixed form, defaults to capture on/shake off and accepts local settings. Do not combine `delivery` and `remoteConfiguration`.

`delivery.timeoutMs` defaults to 30 seconds per request, including configuration/response reading. Direct delivery rejects images above 8 MiB before upload and permits retry after image removal. The private file remains available until delivery settles. Keys are publishable; app IDs and diagnostics do not authenticate app ownership. The server enforces acceptance and abuse limits.

## 8. Capture, diagnostics and privacy

Capture starts before the form appears and has a five-second waiting budget. Missing, protected or unsupported content produces text-only feedback. iOS capture limits the longest edge to 1440 PNG pixels; Android uses 1600. Android honors `FLAG_SECURE`. Native screenshots are not automatically redacted; disable capture before opening feedback on a sensitive screen. Users can remove the screenshot before Submit.

Diagnostics are a best-effort opening snapshot, retained on retry. Missing readings are omitted. The native collectors include OS/model, viewport/language, battery/network, RAM/processor count, power/thermal state, appearance/layout and display information. iOS adds content-size category, locale and path capability flags; Android adds API level, font scale, multiwindow/Picture-in-Picture and network/data-saver hints. Network readings do not prove Internet reachability.

`memoryAvailableAppBytes` on iOS is app allocation headroom; Android's `memoryAvailableSystemBytes` is available system memory. `memoryTotalBytes` is physical RAM on iOS and kernel-accessible RAM on Android. Neither available-memory value measures app usage. Disk space and device uptime are omitted. Viewport dimensions and nested `safeAreaInsets` use iOS points or Android dp; display and screenshot dimensions use pixels. Screenshot scaling can make these differ.

The SDK does not query personal device names, persistent IDs, SSIDs, location, contacts, clipboard, request/console histories or logged-in identity. Identifying values may still appear in screenshots or explicitly supplied text, context and data. No runtime permission prompts are requested. The package includes an iOS privacy manifest and Android network-state/Internet declarations; review your app's disclosures for its actual data use.

## 9. SDK development and troubleshooting

From `sdk/react-native`, use `npm run build`, `npm test` and `npm run codegen` to check TypeScript, protocol/delivery behavior and native bindings. Run `npm pack` after changes to regenerate the distributable, reinstall it in your app and rebuild native code. `native/` is generated staging material; edit canonical `sdk/ios` or `sdk/android` sources when developing their implementation.

| Symptom | Action |
| --- | --- |
| Native module unavailable | Check peer versions/New Architecture, install pods and rebuild; Expo Go cannot load it |
| Invalid hook call / duplicate React | Install the tarball instead of linking the SDK development directory |
| Already initialized / initialize-before-use | Keep one owner, await initialization and avoid pending lifecycle transitions |
| iOS cannot open | Ensure one foreground scene/key window and a visible root controller |
| Shake does nothing or opens two interfaces | Check backend `shakeEnabled`, install one iOS forwarding hook and reserve the developer-menu gesture |
| Configuration fails | Check the GET route, service values, network access and supported response version; retry initialization |
| Image URI disappeared after rejection | Consume inside the attempt; use the fresh URI supplied on retry |
| Old user context after logout | Close the existing draft, then clear/replace future context |
| Native diagnostic changes are missing | Repack/reinstall and rebuild; JavaScript refresh cannot replace native collectors |
