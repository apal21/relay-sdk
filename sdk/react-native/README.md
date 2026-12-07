# Relay for React Native

Send JSON or diagnostics on iOS, Android and React Native Web using the same imports. Native targets reuse Swift/Kotlin capture and device collectors; browsers use the included web implementation. The SDK adds no UI components. Your app owns its interface.

Version `0.1.2` adds automatic web support and inferred app identity.

## Before you start

You need a compatible API URL, team ID, relay ID and publishable key. The default URL is `https://api.feedbackrelay.app`; this repository does not deploy that production backend or create credentials. Set `baseUrl` for another compatible service.

A client always sends to its configured team/relay. Reuse it for repeated sends; create another client for another destination. Up to four sends can run at once per client.

## 1. Check compatibility and install

Native targets use React Native `>=0.86.3 <0.87`, New Architecture and compatible React `^19.2.3`. Core minimums are iOS 15.1 and Android API 24; replay recording needs Android API 26+. The iOS toolchain for RN 0.86.3 requires Xcode 16.1+. Your host can require higher OS versions. Expo needs a development/production native build. Expo Go and Legacy Architecture are unsupported. Native bindings support only iOS and Android; React Native Windows/macOS are unsupported.

From your app folder, install the SDK:

```sh
npm install @feedbackrelay/react-native
```

For bare iOS, install pods using your app's normal CocoaPods command, then rebuild its native target. For Expo, run your normal prebuild/native build flow, such as `npx expo run:ios` or `npx expo run:android`. Reloading JavaScript alone cannot add a native module.

The package includes shared Swift/Kotlin sources, resources and manifests. Do not also install the standalone native SDKs or link sibling source folders. React/React Native peers are optional for browser-only installs, so npm does not add a native framework there; native hosts still need the versions and architecture listed above.

This checkout prepares npm `0.1.4`; it is not published yet. npm `0.1.3` still uses the earlier `100 Continue` workaround. To test the source fix, install the matching local archives and rebuild the native app; reloading JavaScript is not enough.

### Expo Web

Use the same `@feedbackrelay/react-native` import in Expo Web or React Native Web. The bundler selects the included browser entry automatically; no separate web SDK installation, host `relay.web.ts` adapter or WebView is needed. The default/browser entry supports imports and client creation during server rendering; web sends require a browser document.

Browser core API floors are Chrome/Edge 93+, Firefox 92+ and Safari/iOS Safari 15.4+. Your host can require newer browsers. Browser capture is an approximate DOM rendering with CSS and cross-origin limitations, not native window capture.

## 2. Create a client and send

```ts
import { createRelayClient, RelaySendError } from '@feedbackrelay/react-native';

const relay = createRelayClient({
  teamId: 'your-team-id',
  relayId: 'your-relay-id',
  publishableKey: 'your-publishable-key',
});

async function sendRelay(message: string): Promise<void> {
  try {
    const receipt = await relay.send({ message, rating: 3 });
    // Show success after receipt arrives.
  } catch (error) {
    if (error instanceof RelaySendError) {
      // Show failure; retain error.submissionId for explicit retry.
    }
  }
}
```

Call `void sendRelay(message)` from your form's Submit handler. Keep the client in your app object or React ref and destroy it when that app object is permanently removed. There is no singleton initialization or settings request. Capture and file allowances are configured locally. Optional `appVersion` and `appBuild` override the native bundle/package values; `context` supplies initial custom values.

Only `teamId`, `relayId` and `publishableKey` are required. `appId` defaults to the iOS bundle ID, Android package or browser origin (scheme, host and port, without a path, query or fragment). It falls back to `unknown` when identity is unavailable or the browser origin is opaque. Set `appId: 'com.example.app'` explicitly when you need a stable override. App identity is metadata, not authentication.

`send` accepts input directly: finite JSON is exact; Errors, dates, bigint, circular/custom objects become size-limited diagnostic summaries automatically. Oversized/deep valid JSON fails rather than truncating. There is no diagnostic flag or converter.

## 3. Send errors and custom objects

```ts
async function reportDiagnostic(input: unknown): Promise<void> {
  try { await relay.send(input); }
  catch (sendError) { /* Show reporting failure; keep normal app recovery. */ }
}

function reportCheckoutDetails(): void {
  const details: Record<string, unknown> = { screen: 'Checkout', itemCount: 2 };
  details.self = details;
  void reportDiagnostic(details);
}
```

Inside your existing error handler, call `void reportDiagnostic(appError)`. Connect `reportCheckoutDetails` to your own diagnostic button. Send the Error itself, rather than JSON.stringify or only its message. JavaScript captures available name/message/stack/cause/code and own data before the native bridge. Cycles become references; dates/maps/sets/bigint/special numbers use markers and binary values carry length only. Ordinary getters/custom serialization are skipped, but custom proxies/formatters may still run code. The summary has size limits and may omit fields.

## 4. Send fields and files

Use React Native FormData for fields and attachments. Text parts stay strings; JSON preserves numeric/boolean values. The URI must already be readable by your app; the SDK does not open a picker or request permissions:

```ts
async function sendAttachment(fileUri: string): Promise<void> {
  const values = new FormData();
  values.append('tag', 'one');
  values.append('tag', 'two');
  values.append('attachment', { uri: fileUri, name: 'note.txt', type: 'text/plain' } as unknown as Blob);
  try { await relay.send(values); }
  catch (error) { /* Show failure; keep the original input/ID for Retry. */ }
}
```

Call this from your host action with an existing `file://` URI. The type assertion is for TypeScript compatibility; React Native receives the URI object, not a Blob or copied bytes. Android also accepts `content://` with an existing host grant when its provider can report a usable file length. If inspection fails, copy the file into your app cache and send its `file://` URI instead. Only a URI object inside FormData is a file part; an ordinary `{ uri: ... }` object sent alone is JSON. Keep files readable and unchanged until completion and any retry. SDK cleanup never deletes host-owned attachments.

Form text, names and file URIs must be valid Unicode; malformed text returns invalid-data.

On web, use browser `File`/`Blob` parts in FormData, not native URI objects. Repeated fields and files remain real multipart; the SDK adds private `_relay_metadata` and rejects caller `_relay_` fields. Native file bytes are not read into JavaScript/base64; browser files remain binary.

## 5. Retry, cancel and clean up

Retain original input and `RelaySendError.submissionId` after failure. A Retry button keeps the original input/files and `{ submissionId: savedId }`. A new occurrence omits the ID. Do not automatically retry. The server must return the first accepted receipt for a repeated ID.

```ts
let activeSend: AbortController | undefined;
async function sendCancelable(): Promise<void> {
  if (activeSend) return;
  const controller = new AbortController();
  activeSend = controller;
  try {
    await relay.send({ message: 'Example' }, {
      signal: controller.signal,
      context: { screen: 'Checkout' },
      screenshot: false,
    });
  } catch (error) { /* Show cancellation/failure; acceptance may already have happened. */ }
  finally { if (activeSend === controller) activeSend = undefined; }
}
function cancelActiveSend(): void { activeSend?.abort(); }
function disposeRelay(): void { relay.destroy(); }
```

Connect `sendCancelable` and `cancelActiveSend` to your Send/Cancel controls; call `disposeRelay` when this app object is permanently removed. Keep the controller in your owner/ref if these helpers live inside a React component. `destroy()` is terminal.

Retry only on the same client/relay with the saved input/files and ID; a new occurrence gets a new ID. Clear saved retries when replacing the client. A server may have accepted a request before cancellation or a lost response, so it must return the original receipt for that ID.

## Inspect collected data

The optional observer supplies collected JSON and optional PNG before delivery: a borrowed URI on native, or a `Blob` on web. Copy a native URI synchronously into your app's own cache before returning:

```ts
let collectedJSON: string | undefined;
let collectedPNG: string | Blob | undefined;
async function sendWithPreview(
  input: unknown,
  copyPNGToCache: (borrowedURI: string) => string,
): Promise<void> {
  try {
    const receipt = await relay.send(input, {
      onCollected: (json, png) => {
        collectedJSON = json;
        collectedPNG = typeof png === 'string' ? copyPNGToCache(png) : png;
      },
    });
    // Show acceptance separately from the local preview.
  } catch (error) { /* Keep the owned preview even when delivery failed. */ }
}
```

`copyPNGToCache` is your host's synchronous file-copy function, returning its own file URI. It must copy, not return/move/delete the SDK file. An async copy or returned Promise does not extend the borrow. For an Expo host already using expo-file-system, use File.copySync here; File.copy is asynchronous. The SDK adds no file library. On web, retain the Blob and create/revoke an object URL only if your viewer needs one; the SDK creates none automatically. In a React component, store JSON/media with state setters so the viewer rerenders. Remove old host copies or display URLs when replacing/closing them. Keep the callback short.

The JSON string `{ submission, formData? }` contains normalized data/metadata and PNG/file descriptors, never SDK binary bytes/URIs or credentials; explicit input/context remain. No PNG is supplied when capture is absent or replay replaces it. Video uses the optional recorder's preview API. The callback runs once after collection/validation and before delivery; throws/rejected Promises are contained and not awaited. Omitting it adds no preview serialization/file copy or UI. A local preview does not confirm acceptance. See the [snapshot reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#local-collection-observer).

## Failure behavior

For quiet background reporting, use `void relay.send(error)`. The SDK observes an ignored send promise internally without showing UI or logging a failure. The original promise still rejects: use try/catch when awaiting it, and catch failures in any promise chain you create. Invalid client configuration or context updates still throw synchronously; handle those in your setup/action code. A bridge failure before ID assignment may have no submission ID.

## Context

Use `relay.setContext({ screen: 'Checkout' })` to replace stored context, or `relay.clearContext()` to empty it. The per-send `context` option replaces it for one send. Context must be valid JSON; invalid values leave the previous context unchanged. Values are copied when sending; later changes affect future sends. Cancel old-user sends before clearing identity context on logout.

## Capture and privacy

Capture defaults to enabled. Client/per-send `screenshot: false` prohibits it. The SDK does not fetch capture settings from the backend. Native capture uses the active app window/Activity; no host means no image. Android protected windows are respected. Native screenshots are not automatically redacted.

Native capture returns a private temporary PNG URI to the SDK. Android uploads it through the SDK-local native multipart transport; iOS uses the installed React Native fetch transport. The SDK waits for final acceptance before native cleanup. Image bytes stay native and are never bridged as base64; no new runtime library is added. The iOS privacy resource and Android normal networking permissions are staged with the package. No window or gesture setup is needed.

Browser capture lazy-loads the DOM renderer and excludes passwords, iframes and `data-relay-private` elements without changing the live page. Optional `privateSelectors: ['.payment-details']` adds browser-only CSS exclusions; native targets ignore this option. Browser submissions use the canonical `@feedbackrelay/web` SDK identity and `web` platform, with browser diagnostics. See the independent [web SDK guide](https://github.com/apal21/relay-sdk/blob/main/sdk/web/README.md) for rendering limitations.

Capture failure, no foreground host or an expired capture budget sends without an image. Drawing cannot always be interrupted; late images are ignored. A PNG upload failure fails the send. For `screenshot-too-large`, your UI can offer a retry with capture disabled and the same submission ID.

Device details are one-time snapshots such as OS/model, viewport, language, RAM and network hints. Native `batteryLevel` is a fraction from 0 to 1: multiply by 100 for a percentage, or display Unavailable when absent (including on some simulators/emulators). Browser battery is omitted. No persistent device ID, location, clipboard, logs or disk scan is collected. See the [field reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#device-information-and-units) for exact readings and units.

## Local settings and service requests

Configure file allowances when creating the client:

```ts
const relay = createRelayClient({
  teamId: 'your-team-id', relayId: 'your-relay-id',
  publishableKey: 'your-publishable-key',
  screenshot: false,
  uploadLimits: { maxFiles: 2, maxFileBytes: 1048576, maxTotalFileBytes: 2097152 },
});
```

Omitted `uploadLimits` use 10 files, 3 MiB (3,145,728 bytes) each and 3 MiB combined. A supplied object needs all three values as nonnegative safe whole numbers. Any zero disables file parts, including empty files. Limits may be raised or lowered. The SDK checks count/readable size before upload; the service must enforce its own limits independently.

Each event uses `POST /v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. There is no GET settings request. A screenshot first obtains a ticket at `/uploads`, uploads its PNG binary and then finalizes the event.

Strings, JSON and automatic diagnostics use a JSON envelope with `Content-Type: application/json`. FormData uses multipart with a generated boundary, preserves file MIME types and adds `_relay_metadata`. Do not set the multipart header yourself. The result is `{ id, submissionId, receivedAt }`; see the [service contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md).

Android multipart uses a small native transport backed by React Native's existing OkHttp dependency. It generates the boundary, checks file lengths and opens a fresh URI stream for each body write, including normal HTTP connection recovery. Its bounded request queue is separate from other app requests; existing TLS and authenticated proxy settings are preserved. It does not add `Expect: 100-continue`, require that handshake or add an SDK retry loop. Form files, PNG and MP4 share this transport; JSON, iOS and web keep their existing transports.

## Optional video replay

The core package only captures a PNG. Install [@feedbackrelay/react-native-replay](https://github.com/apal21/relay-sdk/tree/main/sdk/react-native-replay) to record up to the preceding ten seconds as an optional MP4:

```ts
import { createReplayRecorder } from '@feedbackrelay/react-native-replay';
const recorder = createReplayRecorder({ fps: 'auto' });
const relay = createRelayClient({
  teamId: 'your-team-id', relayId: 'your-relay-id',
  publishableKey: 'your-publishable-key', replay: recorder,
});
```

A replay client uses video instead of PNG; it never falls back to a screenshot. The event receipt does not wait for video export/upload. Media failures stay in the background and cannot turn an accepted event into a failure. Client/per-send `screenshot: false` also prohibits replay for that send.

The optional addon recorder also exposes read-only `currentFPS`: `const selectedFPS = recorder.currentFPS`. It is the selected capture target, not measured throughput, and is undefined while inactive/backgrounded/unavailable. The core client has no FPS property or sampling timer.

**Automatic FPS:** Native targets follow their iOS/Android controller; browsers use measured capture cost and resource bounds without requesting CPU/RAM/battery access. Three healthy checks are needed per increase; Auto may stay at 1. See the [exact rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules).

A recorder may be shared by clients using the same backend, team and app. `relay.destroy()` detaches one client; native capture ownership is released after the last enabled client detaches and any running media work settles. The same recorder may attach again later; `recorder.destroy()` stops it permanently. Context updates do not clear video history. At a user identity boundary, cancel old-user work, call `recorder.clear()`, then replace or clear context and saved retries. Read the addon guide for installation, lifetime, resource limits and its offline `preview()` API. It supplies a borrowed native URI or browser video Blob for your own player without contacting the service, separately from `onCollected` JSON/PNG.

## Limits and data handling

| Resource | Limit |
| --- | --- |
| JSON data / context | 64 KiB each; 32 levels and 10,000 values |
| Diagnostic summary | 32 KiB; 8 levels, 500 nodes, 50 entries/container, 8 KiB strings; best-effort 25 ms inspection budget |
| Final JSON or multipart metadata | 128 KiB |
| Multipart structure | 1,000 caller parts; 64 KiB field names/text |
| Field name / filename / MIME | 128 / 255 / 127 UTF-8 bytes |
| Screenshot | 8 MiB; five-second capture budget, late images ignored |

Sizes use encoded UTF-8 bytes; KiB/MiB use 1,024-byte units. These resource limits are separate from configured file allowances. Custom objects can run app code during inspection; the time budget cannot forcibly stop that code.

Only diagnostic summaries redact common credential keys. Exact JSON, form fields/files and context are not redacted. Secrets inside strings, stacks or screenshots are not detected. Send only data your app intends to share.

Publishable keys identify submission scope, not app authenticity. The service must enforce access, size and rate limits. Licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses.

After a receipt, cancelling the completed send does not stop its separate media job. Destroy that client to cancel its media, or clear the recorder to discard all retained history and media.

## Contributor development

To test unpublished source, use Node.js 26/npm and a complete repository checkout. Prepare the matching web, core and replay archives together:

```sh
cd "/path/to/relay-sdk"
node sdk/scripts/prepare-npm.mjs "/absolute/path/to/relay-artifacts"
```

The output folder must be empty or nonexistent and outside the checkout. Preparation builds and checks packages one at a time; it does not publish. Install web and core archives in a separate app, using the filenames in that folder if the source version differs:

```sh
cd "/path/to/your-react-native-app"
npm install "/absolute/path/to/relay-artifacts/feedbackrelay-web-0.1.4.tgz" "/absolute/path/to/relay-artifacts/feedbackrelay-react-native-0.1.4.tgz"
```

Install the matching web archive alongside core so unpublished dependency versions resolve locally. Normal registry installation resolves the web dependency automatically. Add the matching replay archive only when needed. Rerun preparation/reinstall after source changes and restart the bundler; rebuild when native code changes.

### Checks

Preparation runs the package checks. For focused checks afterward, run these from this SDK folder:

```sh
npm run build
npm test
npm run codegen
npm pack
```

For native bridge checks, use an installed iOS simulator or a built Android host containing this package:

```sh
RELAY_IOS_DESTINATION='platform=iOS Simulator,id=YOUR_SIMULATOR_UUID' npm run test:ios-bridge
npm run test:android -- "/absolute/path/to/your-native-host/android"
```

Run these separately. Android needs Java/Android SDK paths, `openssl` on PATH and one connected device; its default module is `:feedbackrelay_react-native`. Pass another `:module` after the path if needed, followed by `--offline` only when dependencies are cached. The runner uses synthetic provider fixtures and a temporary local HTTP/1.1/HTTP/2 server. Only the test client trusts its temporary certificate; SDK TLS verification is unchanged. The runner cleans up its server, certificate and forwarded ports without editing installed SDK sources.

Also build from an installed archive without sibling source folders. See [AGENTS.md](AGENTS.md) and the [verification record](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md).
