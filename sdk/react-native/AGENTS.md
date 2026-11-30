# React Native agent guide

Read the host instructions and [README.md](README.md). Use the host's UI.

## Integrate

Use Node.js 26/npm for this checkout's build and packaging commands; Node is a development tool, not a device/browser requirement.

Use @feedbackrelay/react-native on RN >=0.86.3 <0.87, New Architecture and compatible React ^19.2.3. Core minimums are iOS 15.1/API 24; replay recording needs Android API 26+. RN 0.86.3 iOS tooling needs Xcode 16.1+; hosts may require higher OS versions. Install @feedbackrelay/react-native@0.1.0 from npm, or use the README's local archive steps for source changes. Install pods and rebuild. The npm package includes native sources, so no standalone CocoaPods or Maven registry package is needed. Expo needs a native build; Expo Go and Legacy Architecture are unsupported. Native bindings support only iOS/Android; React Native Windows/macOS are unsupported.

The Android upload-handshake fix is source-only; npm `0.1.0` is unchanged. A published fix requires a new version. Contributor-only archive steps can test it locally.

`createRelayClient({appId,teamId,relayId,publishableKey,...})` returns immediately; `send(input, options?)` returns a receipt Promise. No singleton/startup call is needed. Web screens use a host relay.web.ts adapter importing @feedbackrelay/web, not native bindings or a WebView.

FormData accepts {uri,name?,type?} files. file:// works; some Android content:// providers cannot supply a usable length. On inspection failure, copy into host cache and send file://. Keep caller files readable/unchanged through send/retry; never delete them. A URI object outside FormData remains JSON. JavaScript uses the installed RN fetch and never reads image/file bytes or base64.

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

The spec is src/NativeRelaySDK.ts, Codegen name RelaySDKSpec, native module `RelaySDK`. Edit shared Swift/Kotlin sources, then stage into native/; do not fork implementations. Run build, test, Codegen and pack. Bridge changes need both native builds from an archive without sibling source/symlinks, one platform at a time. Use README commands test:ios-bridge and test:android; Android provider fixtures belong only to the test APK. Check the host web adapter separately. Codegen alone is not device validation.

## Local collection preview

Use optional per-send `onCollected(json, png)` for local inspection before ticket/upload/event requests. Emit it once after collection/file preparation/PNG and validation. JSON remains `{submission, formData?}` with ordered text/file descriptors, no binary/SDK URI/key; explicit caller data/context remain. Supply the actual selected PNG separately, absent when no capture or replay is configured. Reuse capture, never recapture or change transport. RN uses `(json: string, pngURI?: string)`. The SDK URI is borrowed only synchronously inside the callback: a host must copy synchronously before return, never retain/move/delete it. Async callbacks/copies are not awaited and cannot extend the borrow. No image bytes/base64 cross JS. A host web adapter receives the web SDK Blob instead and must follow web ownership rules.

Contain observer errors and recheck cancellation afterward. No observer means no extra preview serialization/copy. Supply it again for retries. The host owns local data/image UI and cleanup; no server echo or receipt is needed for a preview. Optional video uses recorder.preview separately, not this callback.

## Failure isolation

Keep ignored send promises internally handled without changing await/catch rejection; do not create a second rejected promise or install global error listeners. Host-created chains/tasks still need their own catch. Invalid setup validation remains explicit. Add no error UI, console logging, automatic retries or blanket suppression of host errors.

## Contract and safety rules

- Bind `teamId`/`relayId` at creation. Use one client per destination, at most four active sends per client. When replacing a client, clear its owner's saved retry state.
- `send` preserves ordinary JSON. Errors, cycles and other non-JSON values get a size-limited diagnostic summary. Valid JSON over a byte/depth/node limit must fail, never silently truncate. No diagnostic flag, converter or extra send method.
- POST to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. Use the actual body type: JSON envelope is `application/json`; form data is multipart with a generated boundary. Each file part has its own MIME type.
- Android multipart adds `Expect: 100-continue` to check the connection before consuming native file streams. The system HTTP client may reconnect before the body; add no SDK retry loop. API/upload servers and proxies must handle this handshake. Preserve JSON/iOS/web behavior and automatic boundaries.
- Preserve form order/repeats/binary. Reject caller `_relay_` names; append `_relay_metadata` JSON with `kind: data` and no `data` member. Captured screenshots use their separate `/uploads` flow.
- Use local uploadLimits at creation: all three nonnegative safe integers when supplied; defaults 10 files/3 MiB each/total. Any zero disables file parts. No GET settings, backend-trigger configuration or SDK retry loop. The service validates independently.
- Keep the README's resource bounds: JSON/context 64 KiB each, metadata 128 KiB, diagnostics 32 KiB, multipart 1,000 caller parts/64 KiB names+text and screenshot 8 MiB/5-second capture budget. These are separate from file policy.
- Context replaces rather than merges and is copied per send. Cancel old-user work before clearing identity context. Client screenshot prohibition wins over per-send enabling and also applies to replay.
- Only diagnostic summaries redact common credential keys. Exact JSON, context, fields/files and screenshots are not automatically redacted. Keep app error recovery separate from reporting failure.

The app owns all UI and file selection. Add no UI, global error interception, polling, gestures, queue, permissions or runtime dependency. Preserve required resources/notices. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish unless requested.

## Optional replay

Keep automatic-rate behavior and threshold changes aligned with the [automatic FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules). Do not claim identical iOS/Android/web policies or equate the selected target with measured throughput.

Core has only opaque RelayReplayProvider/attachment/lease interfaces. Never import encoders into core. A config replay provider replaces PNG completely. Attach once at creation with normalized backend/team/app and destination relay/key, enabled by the global screenshot ceiling. Freeze before inspecting supplied data or awaiting native work; `accepted(receipt)` transfers to the addon only after durable event receipt. Invalid data releases its lease. Do not await replay export/upload. Ordinary main delivery failure retains the original lease for up to 60 seconds for explicit same-ID retry. Explicit abort/destroy cancels/detaches; context changes do not clear history. The host calls recorder.clear at identity boundaries.

Only the optional addon's concrete recorder exposes `preview()`; keep the core provider opaque. It prepares local media without send/HTTP and returns a borrowed URI or omission. A host player must copy the clip into host-owned cache before releasing it, then remove its own copy when playback ends/replaces. Do not add file-copy/player dependencies to core or put that video URI into onCollected. Native batteryLevel remains a 0–1 collected snapshot; web battery stays absent.

Only the optional concrete addon recorder exposes readonly currentFPS:number|undefined, reading existing native selected-rate state. It is not measured throughput; inactive/backgrounded/unavailable/destroyed yields undefined. Add no core-client field, SDK timer or telemetry.

The separate @feedbackrelay/react-native-replay package owns one background media worker, native compressed recording/MP4 URI leases and its sidechannel requests. Stage canonical recorder/encoder sources only, excluding native SDK delivery. No images/base64/bytes cross JS. Build/install both independent archives to check autolinking.
