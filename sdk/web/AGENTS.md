# Web feedback SDK: agent guide

Use this guide to integrate the existing SDK into a browser app. Read the app's own instructions and [README.md](README.md) first. It is framework-neutral; reuse the app's lifecycle and UI without recreating the SDK dialog or transport.

## Install and initialize

1. The package is unpublished. In its source checkout, use Node.js 26, `npm ci` and `npm pack`; install `feedback-sdk-web-0.1.0.tgz` in the app. Use the host's existing ESM/TypeScript build tool.
2. Imports are safe during server rendering. Create the app-owned client and invoke it in browser code after the DOM exists; do not open a form on the server.
3. Retain one client between actions. `appId` is required report metadata. Replace all service placeholders with supplied values; do not invent an API, account or key.

```ts
import { createFeedback } from '@feedback-sdk/web';

const client = createFeedback({
  appId: 'com.example.app',
  delivery: {
    baseUrl: 'https://your-api.example.com',
    projectId: 'your-project-uuid',
    triggerId: 'your-trigger-uuid',
    publishableKey: 'your-publishable-project-key',
  },
});
```

Choose exactly one mode: `delivery` or an async `onSubmit`. A custom handler can fetch backend settings through `remoteConfiguration` instead of `delivery`. Callback-only local mode always uses the fixed form and defaults to capture on/shortcut off. Do not silently replace a failed production connection with local success.

## Invoke the configured trigger

From an existing browser action, await and catch errors:

```ts
const result = await client.invoke({ screen: 'help' });
```

- `result.status` is `presented`, `alreadyOpen` or `submitted`. Only `submitted` confirms acceptance and includes `reportId`. Forms return before user submission; another call keeps original draft/data. Another pending event call rejects as busy.
- `form` opens a fixed text area, optional removable screenshot, Submit and Close. `event` sends without UI. `open()` remains form-only; use `invoke` when backend type selects the action. Do not add dynamic fields, a media picker or global error listeners.
- Pass strings, errors and objects directly to `invoke`. The SDK produces bounded JSON-safe data with available error details and circular/shared reference markers. Do not use `JSON.stringify(error)` or add another serializer. Redaction is limited to common credential keys, not secrets embedded in strings.
- Context is separate strict JSON. Use `setContext`, `clearContext` or invocation options; per-invocation context replaces configured context. On logout, `close()` before clearing identity context.

## Backend configuration

One client uses one `triggerId`. Built-in delivery GETs settings and POSTs reports at the same URL, with `X-Feedback-Key`:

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

The backend controls type, enabled state, screenshots and an optional form shortcut. Events ignore shake/shortcut; web has no shake detector. `invoke` awaits initial settings. Use `refreshConfiguration()` for later changes; there is no polling or persistent cache. Do not use `formId` or append `/configuration` or `/events`. The SDK handles `/uploads`, binary upload and matching acceptance receipts. Allow CORS for GET, POST, OPTIONS, `Content-Type` and `X-Feedback-Key`; the storage upload also needs suitable CORS. Keys are publishable scope identifiers, not app attestation. Never embed server credentials.

## Privacy, cancellation and cleanup

- This platform uses `screenshot: false` in configuration/invocation options, or `setScreenshotEnabled(false)`, as a host privacy restriction. Do not substitute the native option name `screenshotEnabled`. Enabling cannot override backend disabling. Event screenshots have no preview or user Submit step.
- The built-in lazy renderer approximates the visible DOM; do not install another renderer or request screen sharing. Mark sensitive regions with `data-feedback-private` or initialization `privateSelectors`. Password fields, SDK UI and iframe content are excluded. Exclusions affect the clone, not the live page; unsupported CSS/cross-origin content can be missing.
- Connected shortcuts come from the backend; `setShortcut` is local-mode only. Do not duplicate SDK keyboard listeners. Shortcuts run only in a focused, visible document and ignore editable fields, repeated keys and input composition.
- A custom `onSubmit(report, { signal })` must return a Promise, await all work, reject on failure and observe cancellation. Screenshots use `Blob`, not base64; ordinary JSON serialization does not upload them. Form failure retains its draft/ID.
- Event delivery failure exposes exported `FeedbackInvocationError.reportId`; explicitly retry with original input and `{ reportId }`, optionally `screenshot: false` for an oversized image. There is no automatic retry or queue. An invocation `signal` or `close()` cancels cooperatively.
- `close()` discards current work and keeps the client reusable. `destroy()` is terminal; call it when its owner is permanently removed. In React, use an effect/ref with cleanup; avoid destroying on a Back/Forward-cache `pagehide` event whose `persisted` flag is true.
- Add no dependencies, diagnostic collection, permissions, assets or tracking. Keep host disclosures accurate for supplied data and screenshots.

## Verify an integration or SDK change

Run the host's build/type checks. Check form removal/retry/Close, focus restoration, the configured shortcut/event path and server-rendering imports where applicable. Do not claim live delivery without a compatible service.

For SDK source changes, `src/index.ts` owns the client lifecycle; `types.ts`, `delivery.ts`, `payload.ts`, `capture.ts` and `dialog.ts` separate API, network, input, capture and UI behavior. Keep README examples/declarations aligned. From this SDK source directory:

```sh
npm ci
npm run typecheck
npm test
npm run test:package
```

UI/capture/shortcut changes also need `npm run test:browser` after `npx playwright install`. These commands require the source checkout; installed archives contain no development tools. Documentation-only changes need link/example/package checks, not the full browser suite. Report unavailable checks; preserve third-party notices, licensing and the lazy renderer. Do not publish unless requested.
