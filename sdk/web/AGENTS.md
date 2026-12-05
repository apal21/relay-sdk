# Web agent guide

Integrate the basic SDK by default. Add replay dependencies, imports, configuration or recording only when the developer explicitly requests replay. Otherwise, skip replay sections. Preserve existing replay that the developer has explicitly requested.

Read the host instructions and [README.md](README.md). Keep the host's UI/framework.

## Integrate

Use Node.js 26/npm for this checkout's build and packaging commands; Node is a development tool, not a device/browser requirement.

Install with `npm install @feedbackrelay/web@0.1.3`. Use the README's contributor archive steps only for source changes. `createRelayClient` requires only teamId/relayId/publishableKey. appId defaults to browser origin (scheme/host/port, no path/query/fragment), or unknown for unavailable/opaque origins; retain an explicit override. Other options include baseUrl, app release, context, screenshot restriction, private selectors, local uploadLimits and replay. `send(input, options?)` returns a receipt Promise. Imports/factory construction stay SSR-safe; sends and recording need a browser. Core source/API floors are Chrome/Edge 93+, Firefox 92+ and Safari/iOS Safari 15.4+ (Object.hasOwn); do not claim old-browser certification or add polyfills. Plain HTML needs no JavaScript SDK.

Browser FormData/File/Blob uploads real files. Empty files count; never remove caller parts silently. Snapshot without mutating the form. Native HTML uses hidden _relay_key; enhanced forms remove reserved fields before SDK send. No script is required for plain HTML, which returns JSON and adds no SDK diagnostics/capture.

## Errors, objects and retry

With an existing client, keep retry state in its owner:

```ts
import { RelaySendError } from '@feedbackrelay/web';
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

Use AbortSignal for one send and destroy for final cleanup. Preserve lazy DOM capture, password/private/iframe exclusions and the live page. data-relay-private/privateSelectors control masking; no screen sharing.

Edit src/index.ts, data.ts, payload.ts, delivery.ts, metadata.ts or capture.ts as appropriate. Keep types and README examples aligned. Run typecheck, unit and package checks; capture/transport changes also need serial browser checks from the README. Verify the installed archive and preserve third-party notices. Report unavailable browsers honestly.

## Local collection preview

Use optional per-send `onCollected(json, png)` for local inspection before ticket/upload/event requests. Emit it once after collection/file preparation/PNG and validation. JSON remains `{submission, formData?}` with ordered text/file descriptors, no binary/SDK URI/key; explicit caller data/context remain. Supply the actual selected PNG separately, absent when no capture or replay is configured. Reuse capture, never recapture or change transport. Web uses `(json: string, png?: Blob)`; the immutable captured Blob can be retained. The host owns/revokes object URLs. Do not await returned Promises; contain rejections.

Contain observer errors and recheck cancellation afterward. No observer means no extra preview serialization/copy. Supply it again for retries. The host owns local data/image UI and cleanup; no server echo or receipt is needed for a preview. Optional video uses recorder.preview separately, not this callback.

## Failure isolation

Keep ignored send promises internally handled without changing await/catch rejection; do not create a second rejected promise or install global error listeners. Host-created chains/tasks still need their own catch. Invalid setup validation remains explicit. Add no error UI, console logging, automatic retries or blanket suppression of host errors.

## Contract and safety rules

- Bind `teamId`/`relayId` at creation. Use one client per destination, at most four active sends per client. When replacing a client, clear its owner's saved retry state.
- `send` preserves ordinary JSON. Errors, cycles and other non-JSON values get a size-limited diagnostic summary. Valid JSON over a byte/depth/node limit must fail, never silently truncate. No diagnostic flag, converter or extra send method.
- Do not fetch settings. POST directly to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. Use the actual body type: JSON envelope is `application/json`; form data is multipart with a generated boundary. Each file part has its own MIME type.
- Preserve form order/repeats/binary. Reject caller `_relay_` names; append `_relay_metadata` JSON with `kind: data` and no `data` member. Captured screenshots use their separate `/uploads` flow.
- Local uploadLimits defaults to 10 files/3 MiB each/total. An override must provide all three nonnegative safe integers. Any zero disables file parts. Validate before capture/network; the service independently enforces policy.
- Keep the README's resource bounds: JSON/context 64 KiB each, metadata 128 KiB, diagnostics 32 KiB, multipart 1,000 caller parts/64 KiB names+text and screenshot 8 MiB/5-second capture budget. These are separate from file policy.
- Context replaces rather than merges and is copied per send. Cancel old-user work before clearing identity context. Global capture restrictions win over per-send enabling.
- Only diagnostic summaries redact common credential keys. Exact JSON, context, fields/files and screenshots are not automatically redacted. Keep app error recovery separate from reporting failure.

The app owns all UI and file selection. Add no UI, global error interception, gestures, permissions or runtime dependency. Keep replay opt-in and isolated from the core. Preserve required resources/notices. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish unless requested.

## Optional replay

Keep automatic-rate behavior and threshold changes aligned with the [automatic FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules). Do not claim identical iOS/Android/web policies or equate the selected target with measured throughput.

Use `import { createReplayRecorder } from '@feedbackrelay/web/replay'`, then pass `replay: createReplayRecorder({ fps: 'auto' })` at client initialization. Reuse one recorder for clients with the same base URL/team/app. FPS is auto 1–5 or fixed 1–10; invalid values fall back to auto. No backend configuration request, hosted form or HTML recording exists.

Replay additionally needs Chrome/Edge 94+, desktop Firefox 130+ or Safari/iOS Safari 16.4+, HTTPS/localhost and an available H.264 encoder. Firefox Android replay is unsupported. These API floors are not runtime certification. Replay uses privacy-filtered canvas frames directly with WebCodecs H.264 and the restricted MP4 writer. It replaces PNG even when unsupported. Keep the ten-second/keyframe-aware/2 MiB ring, 720-pixel edge, 500 kbit/s target, 8 MiB retained budget, four 60-second leases and one 30-second upload job. Drop work rather than queue captures. Close frames/encoders and pause on hidden/pagehide; pageshow resumes with fresh history. No gestures/vitals are uploaded.

Core communicates through small opaque attach/freeze/accepted/cancel/detach hooks. It catches media-hook failures, preserves its receipt and does not import encoders. Freeze before input/context/diagnostic inspection; cancel a newly frozen lease on local validation failure. Event-associated mux/upload follows durable acceptance in a deferred worker. Explicit local preview can mux before a send and never uploads. Ordinary network/event-delivery failure retains original history within its initial 60-second lifetime; explicit abort/detach/clear/destroy/expiry cancels it. Cancelled/unknown/stale retries omit media, never capture new history. Local screenshot false restricts replay too.

The optional recorder's `preview()` exports local history without send/HTTP. It returns a Promise of either `{video: Blob,width,height,durationMs,startedBeforeEventMs,endedBeforeEventMs,release()}` or `{omitted,release()}`. Keep at most one pending/held preview using the existing worker/lease/byte limits. The host owns its player and object URL; revoke/drop old URLs/Blob references on replacement/clear/unload. SDK release cannot revoke a handed-out Blob. Keep the player private from later capture. Never create a fake receipt or require a server read for playback.

Read-only recorder.currentFPS:number|undefined is the selected adaptive/fixed target, not measured throughput. Return undefined when inactive/hidden/unavailable/destroyed; add no SDK timer or uploaded field.

Post media separately to `/replays` using protocolVersion 1 and the accepted submissionId, with video descriptor or omission reason. Only pending status plus a valid upload ticket permits storage upload. Never send the publishable key to storage. Complete with `{}` at `/replays/{id}/complete`. An initial ready/omitted/failed/expired handshake needs no upload. Completion succeeds only with the ticket's matching id and status ready; other completion replies are media failures retained for explicit retry within the original lease. Preserve bounded response reads and independent cancellation.

Call recorder.clear explicitly at identity changes after canceling old-user work. Context updates alone must not erase shared history. Client destruction detaches only that owner; recorder.destroy is terminal. Union attached private selectors and clear old frame history when stricter. Keep imports SSR-safe and ordinary sends working without encoder support. Verify actual trimmed MP4 playback in other browsers, variable timing, privacy, retries, memory bounds and package subpath imports. Run all checks serially.
