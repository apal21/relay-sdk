# React Native agent guide

Integrate the basic SDK by default. Add replay dependencies, imports, configuration or recording only when the developer explicitly requests replay. Otherwise, skip replay sections. Preserve existing replay that the developer has explicitly requested.

Read the host instructions and [README.md](README.md). Use the host's UI.

## Integrate

Use Node.js 26/npm for this checkout's build and packaging commands; Node is a development tool, not a device/browser requirement.

For unpublished source, run `node sdk/scripts/prepare-npm.mjs /absolute/empty/output` from the repository root. It prepares matching web/core/addon archives serially. Install the matching web and core archives together in a host, plus replay only when explicitly requested; do not rely on npm to resolve an unpublished exact web dependency. Ordinary registry installs resolve it automatically.

Install @feedbackrelay/react-native from npm. Web support is automatic; app identity is inferred unless overridden. Use the README's local archives only for unpublished changes. Native targets use RN >=0.86.3 <0.87, New Architecture and compatible React ^19.2.3. Core minimums are iOS 15.1/API 24; replay recording needs Android API 26+. RN 0.86.3 iOS tooling needs Xcode 16.1+; hosts may require higher OS versions. Install pods and rebuild. The npm package includes native sources, so no standalone CocoaPods or Maven registry package is needed. Expo native targets need a native build; Expo Go and Legacy Architecture are unsupported. React Native Windows/macOS are unsupported.

Version `0.1.4` includes the Android multipart upload fix. Rebuild native targets after upgrading; a JavaScript reload is insufficient. Versions through `0.1.3` use the earlier `100 Continue` workaround. Local source changes still need matching archives.

`createRelayClient({teamId,relayId,publishableKey,...})` returns immediately; `send(input, options?)` returns a receipt Promise. appId is optional: infer the native bundle/package or browser origin without path/query/fragment, falling back to unknown when unavailable/opaque. Keep explicit overrides. Expo Web/React Native Web use the same imports through the included browser entry: no separate web installation, host `.web` adapter or WebView. The default/browser export supports imports and factory construction during SSR; web sends need a browser document. Explicit react-native/main entries stay native. Keep React/RN peers optional for browser-only installs without relaxing native version/New Architecture requirements. Reuse canonical web capture/delivery instead of maintaining a second implementation or loading native bindings in browsers.

Browser core API floors are Chrome/Edge 93, Firefox 92 and Safari/iOS Safari 15.4; the host can require newer versions. Browser replay has higher encoder requirements documented in the addon guide. Do not claim every device/browser is runtime-tested.

Browser submissions retain canonical `@feedbackrelay/web` SDK identity and platform web; native submissions keep their native-package identity. Browser-only `privateSelectors?: string[]` adds CSS capture exclusions; native targets ignore selectors. Preserve password/iframe/data-relay-private exclusions without changing the live DOM. Keep native filename-decoding rules scoped to native transport rather than applying them to browser multipart.

Native FormData accepts {uri,name?,type?} files. file:// works; some Android content:// providers cannot supply a usable length. On inspection failure, copy into host cache and send file://. Browser FormData uses real File/Blob parts. Keep caller files readable/unchanged through send/retry; never delete them. A URI object outside FormData remains JSON. File bytes stay outside JavaScript: Android uses the shared SDK-local multipart transport, iOS uses the installed RN fetch, and browsers retain binary Blobs. Never base64 media.

## Errors, objects and retry

With an existing client, keep retry state in its owner:

```ts
import { RelaySendError } from '@feedbackrelay/react-native';
let failed: { input: unknown; submissionId: string } | undefined;
async function report(input: unknown, submissionId?: string) {
  failed = undefined;
  try { return await relay.send(input, { submissionId }); }
  catch (error) {
    if (error instanceof RelaySendError) failed = { input, submissionId: error.submissionId };
    throw error;
  }
}
```

Call `report(caughtError)` inside existing error handling; catch reporting failure without replacing app recovery. Do not stringify errors. `report({ screen: 'Checkout' })` sends exact JSON; cycles are handled automatically. A manual Retry copies/checks failed, then calls `report(saved.input, saved.submissionId)` and handles its rejection. New occurrences omit the ID. Canceling cannot retract accepted data; the service must deduplicate IDs.

## Lifetime and changes

AbortSignal cancels one send; destroy retires a client. Native screenshot files belong to the SDK and must be released after completion/cancellation. Do not retain them or delete user files.

The spec is src/NativeRelaySDK.ts, Codegen name RelaySDKSpec, native module `RelaySDK`. Edit shared Swift/Kotlin sources, then stage into native/; do not fork implementations. Delegate the browser entry to the matching web dependency. Run build, test, Codegen and pack. Bridge changes need both native builds from an archive without sibling source/symlinks, one platform at a time. Use README commands test:ios-bridge and test:android; Android provider fixtures belong only to the test APK. Check browser/SSR entry resolution independently. Codegen alone is not device validation.

## Local collection preview

Use optional per-send `onCollected(json, png)` for local inspection before ticket/upload/event requests. Emit it once after collection/file preparation/PNG and validation. JSON remains `{submission, formData?}` with ordered text/file descriptors, no binary/SDK URI/key; explicit caller data/context remain. Supply the actual selected PNG separately, absent when no capture or replay is configured. Reuse capture, never recapture or change transport. The signature is `(json: string, png?: string | Blob)`: native URI or browser Blob. A native URI is borrowed only synchronously inside the callback; copy before return, never retain/move/delete it. Async callbacks/copies do not extend the borrow. Browser Blobs can be retained; the host creates/revokes its own display URLs. Add no automatic object URLs or base64 bridge.

Contain observer errors and recheck cancellation afterward. No observer means no extra preview serialization/copy. Supply it again for retries. The host owns local data/image UI and cleanup; no server echo or receipt is needed for a preview. Optional video uses recorder.preview separately, not this callback.

## Failure isolation

Keep ignored send promises internally handled without changing await/catch rejection; do not create a second rejected promise or install global error listeners. Host-created chains/tasks still need their own catch. Invalid setup validation remains explicit. Add no error UI, console logging, automatic retries or blanket suppression of host errors.

## Contract and safety rules

- Bind `teamId`/`relayId` at creation. Use one client per destination, at most four active sends per client. When replacing a client, clear its owner's saved retry state.
- `send` preserves ordinary JSON. Errors, cycles and other non-JSON values get a size-limited diagnostic summary. Valid JSON over a byte/depth/node limit must fail, never silently truncate. No diagnostic flag, converter or extra send method.
- POST to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. Use the actual body type: JSON envelope is `application/json`; form data is multipart with a generated boundary. Each file part has its own MIME type.
- Android multipart uses React Native's existing OkHttp dependency through the core native bridge, shared by form files, PNG and replay MP4. Its private eight-call dispatcher shares the existing executor and connection pool, preserving host TLS/proxy authentication without sharing host queue limits. Never shut down the shared executor/pool. Open a fresh URI stream for each body write and enforce the inspected length. Preserve normal HTTP connection recovery without an SDK retry loop. Do not add Expect/Connection headers, global fetch patches or URL-origin routing heuristics. Keep JSON/iOS/web transports and generated boundaries unchanged. Cancel the native call and settle readers before releasing SDK files; bridge changes require a native rebuild.
- Preserve form order/repeats/binary. Reject caller `_relay_` names; append `_relay_metadata` JSON with `kind: data` and no `data` member. Captured screenshots use their separate `/uploads` flow.
- Use local uploadLimits at creation: all three nonnegative safe integers when supplied; defaults 10 files/3 MiB each/total. Any zero disables file parts. No GET settings, backend-trigger configuration or SDK retry loop. The service validates independently.
- Keep the README's resource bounds: JSON/context 64 KiB each, metadata 128 KiB, diagnostics 32 KiB, multipart 1,000 caller parts/64 KiB names+text and screenshot 8 MiB/5-second capture budget. These are separate from file policy.
- Context replaces rather than merges and is copied per send. Cancel old-user work before clearing identity context. Client screenshot prohibition wins over per-send enabling and also applies to replay.
- Only diagnostic summaries redact common credential keys. Exact JSON, context, fields/files and screenshots are not automatically redacted. Keep app error recovery separate from reporting failure.

The app owns all UI and file selection. Add no UI, global error interception, polling, gestures, queue, permissions or runtime dependency. Preserve required resources/notices. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish unless requested.

## Optional replay

Keep automatic-rate behavior and threshold changes aligned with the [automatic FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules). Do not claim identical iOS/Android/web policies or equate the selected target with measured throughput.

Core has only opaque RelayReplayProvider/attachment/lease interfaces. Never import encoders into core. A config replay provider replaces PNG completely. Attach once at creation with normalized backend/team/app and destination relay/key, enabled by the global screenshot ceiling. Freeze before inspecting supplied data or awaiting native work; `accepted(receipt)` transfers to the addon only after durable event receipt. Invalid data releases its lease. Do not await replay export/upload. Ordinary main delivery failure retains the original lease for up to 60 seconds for explicit same-ID retry. Explicit abort/destroy cancels/detaches; context changes do not clear history. The host calls recorder.clear at identity boundaries.

Only the optional addon's concrete recorder exposes `preview()`; keep the core provider opaque. It prepares local media without send/HTTP and returns a borrowed native URI, browser video Blob or omission, plus release(). Native hosts copy before release and remove their own copy when playback ends/replaces. Browser hosts own display URLs and must revoke them. Do not add file-copy/player dependencies to core or put video into onCollected. Native batteryLevel remains a 0–1 collected snapshot; web battery stays absent.

Only the optional concrete addon recorder exposes readonly currentFPS:number|undefined, reading existing selected-rate state. It is not measured throughput; inactive/backgrounded/unavailable/destroyed yields undefined. Add no core-client field, SDK timer or telemetry.

The separate @feedbackrelay/react-native-replay package owns one media worker, native MP4 URI leases or browser video Blobs, and its sidechannel requests. Native capture ownership releases after the last enabled client detaches, once any retiring media worker settles; the same recorder can later reattach. Do not promise automatic switching to a competing recorder. Stage canonical native recorder/encoder sources, excluding native SDK delivery; reuse browser replay through the matching web dependency. Native media bytes do not cross the bridge. Build/install the matching archives to check autolinking and browser selection.
