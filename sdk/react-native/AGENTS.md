# React Native feedback SDK: agent guide

Use this guide to integrate the existing SDK into a React Native app. Read the app's own instructions and [README.md](README.md) first. Use the native SDK UI and transport; do not recreate them in React.

## Install and initialize

1. Check the host versions before editing: React Native `>=0.86.3 <0.87`, New Architecture, and React `^19.2.3` paired with that host. Native minimums are iOS 15.1 and Android API 24; the host may require higher versions.
2. The package is unpublished. From the SDK source checkout use Node.js 26 and `npm ci`, then `npm pack`. Install the resulting `feedback-sdk-react-native-0.1.0.tgz` in the host. Do not link the SDK's development directory or install a second React copy.
3. Install iOS pods using the host's existing workflow and rebuild both native targets. Expo requires a native development/production build with compatible peers; Expo Go cannot load the module. Do not install the standalone Swift/Kotlin SDKs as well.
4. Keep one initialization owner near the app root. The exported `Feedback` object is a singleton: one active native client and trigger per JavaScript runtime. Replace the placeholders with supplied service values.

```ts
import Feedback from '@feedback-sdk/react-native';

await Feedback.initialize({
  delivery: {
    baseUrl: 'https://your-api.example.com',
    projectId: 'your-project-uuid',
    triggerId: 'your-trigger-uuid',
    publishableKey: 'your-publishable-project-key',
  },
});
```

Use this inside existing asynchronous setup and handle failure in the app. Await initialization before other operations. Cleanup must call `shutdown()` even when initialization is pending; lifecycle transitions are serialized for React StrictMode. A second initialized instance is unsupported; await shutdown before intentional reinitialization.

## Invoke the configured trigger

```ts
const result = await Feedback.invoke({ screen: 'help' });
```

- `result.status` is `presented`, `alreadyOpen` or `submitted`. Only `submitted` confirms acceptance and includes `reportId`. Forms return before user submission; another form call keeps original data/options. Another pending event call rejects as busy.
- `form` renders the native fixed text area, optional removable screenshot, Submit and Close. `event` sends without UI. `open()` is form-only; use `invoke` when backend type selects the action. An event can proceed without a native foreground host, omitting its image/window diagnostics; the JavaScript runtime must still be running.
- Pass strings, errors and other values directly to `invoke`. JavaScript creates bounded JSON-safe data, preserving available error details and circular/shared reference markers before crossing the native bridge. Do not add another serializer or forward live objects/base64 images through native bindings.
- Context is separate strict JSON. Use `replaceContext`, `clearContext` or invocation options; per-invocation context replaces configured context. On logout, await `close()` before clearing identity context.

## Backend and submission mode

One initialization uses one `triggerId`; no per-call override exists. Built-in delivery uses GET for settings and POST for reports at the same URL, with `X-Feedback-Key`:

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

The backend controls type, enabled state, screenshots and optional form shake. Events ignore shake/shortcut; `shortcut` is for web. Native initialization fetches settings before resolving. Use `refreshConfiguration()` for later changes; there is no polling or persistent cache. Do not use `formId` or append `/configuration` or `/events`. The SDK handles `/uploads`, binary upload and acceptance; await all steps. Never embed server credentials or treat a publishable key/app ID as proof of app authenticity.

Choose exactly one mode: `delivery` or an async `onSubmit`. A custom handler can use backend settings through `remoteConfiguration` instead of `delivery`. Callback-only local mode always uses the fixed form and defaults to capture on/shake off. Do not silently replace a failed production connection with local success.

## Privacy, files and cleanup

- Host/global or invocation `screenshotEnabled: false` can restrict backend capture; enabling cannot override backend disabling. Native capture is not automatically redacted. Event screenshots have no preview or user Submit step.
- Android shake uses foreground lifecycle tracking. iOS needs the explicit UIKit forwarding documented in the README, including Expo's existing root-controller hook. Do not swizzle, replace live windows or take first-responder ownership. Preserve native hooks across Expo regeneration and avoid competing development-menu shake actions.
- Custom `onSubmit(report, { signal })` must return a Promise, resolve only after delivery completes, reject on failure and observe cancellation. `report.screenshot.uri` is a private temporary PNG. Consume it before resolution, rejection or cancellation; retries supply fresh URIs. Never persist it as a durable asset.
- Form failure retains its draft/ID. Event delivery failure exposes exported `FeedbackInvocationError.reportId`; explicitly retry with original input and `{ reportId }`, optionally `screenshotEnabled: false` after an oversized image error. There is no automatic retry or queue.
- `close()` cancels active work. `shutdown()` releases native/listener resources and permits later awaited initialization. Do not install automatic global error listeners or error boundaries unless separately requested.
- Keep dependencies, assets, permissions and diagnostic collection unchanged. Preserve the native privacy manifest/network declarations and accurate host disclosures.

## Verify an integration or SDK change

Run the host's type/build checks and rebuild native code after SDK updates. Check initialization/cleanup, form removal/retry/Close and the configured event path. Do not claim live delivery without a compatible service.

For SDK source changes, TypeScript API/types live in `src/`; `src/NativeFeedbackSDK.ts` defines Codegen. Native adapters live in `ios/` and `android/`. `native/` is generated: change canonical Swift/Kotlin sources in their SDK source checkout, then pack again. Never edit installed `node_modules` or staged native copies. From this SDK source directory:

```sh
npm ci
npm run build
npm test
npm run codegen
npm pack
```

These commands require the source checkout, not the installed archive. For iOS bridge changes, select an installed simulator with `xcrun simctl list devices available`, replace `SIMULATOR_UDID`, then run:

```sh
FEEDBACK_IOS_DESTINATION='platform=iOS Simulator,id=SIMULATOR_UDID' npm run test:ios-bridge
```

Native/Codegen changes also need repacking, reinstalling and rebuilding the affected host target. Run canonical native SDK checks for core changes. Documentation-only changes need link/example/package checks, not native rebuilds. Report unavailable checks; keep licensing unchanged and do not publish unless requested.
