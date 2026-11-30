# React Native replay agent guide

Read [README.md](README.md) and the host instructions. This optional package extends @feedbackrelay/react-native without adding encoders to core.

## Public integration

Install @feedbackrelay/react-native@0.1.0 and @feedbackrelay/react-native-replay@0.1.0 from npm. Contributors can build/install both archives as shown in README.md to test source changes. Native sources and resources are already included; do not add standalone Swift/Kotlin packages to the same host.

The Android upload-handshake fix is source-only; npm `0.1.0` is unchanged. A published fix requires a new version. Contributor-only archive steps can test both patched packages locally.

Use Node.js 26/npm for this checkout's build and packaging commands; Node is a development tool, not a device/browser requirement.

`createReplayRecorder({fps?:'auto'|number})` returns a RelayReplayProvider. Default/invalid FPS is automatic, starting 1 and adapting 1–5; valid integer 1–10 is fixed. Duration is always 10 seconds. Pass `replay: recorder` at core client creation; reuse only across the same normalized backend/team/app. Different relays/keys may share that binding. The existing screenshot boolean ceilings both PNG/replay. A replay client never falls back to PNG.

The host owns UI/error handlers. No gestures, audio, polling endpoints or automatic app error interception. Context updates do not erase history. Identity changes require host cancellation, recorder.clear and context/retry replacement. Client.destroy detaches one owner; recorder.destroy is terminal.

History is up to ten seconds; startup/keyframes/budgets can shorten it. Apple guideline 2.5.14 requires host-owned explicit consent and recording indication. Do not enable attachment before those are in place; add no consent UI to this SDK.

## Lifecycle and transport

Keep automatic-rate behavior and threshold changes aligned with the [automatic FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules). Do not claim identical iOS/Android/web policies or equate the selected target with measured throughput.

Opaque core hooks attach/freeze/accepted/cancel/detach must stay synchronous and cheap. Freeze pins existing compressed history before the event network request. Event-associated export/upload starts only after the durable receipt; an explicit local preview can mux/export before any send and never uploads. Never await media from core or change a successful event receipt because replay failed. The core onCollected observer carries JSON and an optional PNG (absent for replay); never put video bytes, URIs or status into it.

Keep one actual media worker, at most 4 leases, 60-second frozen lifetime and 30-second jobs. Ordinary main/sidechannel failure retains the original clip for explicit same-ID retry; never retry automatically or capture new history on an unknown retry. Capture-disabled retries discard prior image use without renewing lease lifetime. Cancellation aborts work but holds the worker/file until the actual read/export settles. No Promise.race that starts replacement work while an old file reader still owns resources.

Sidechannel: POST same relay URL + /replays, body {protocolVersion:1,submissionId,video:{mimeType:'video/mp4',byteSize,width,height,durationMs,startedBeforeEventMs,endedBeforeEventMs}} or omitted reason. Only pending+upload response permits binary multipart fields+file; storage has no key. Complete with POST /replays/{id}/complete body{}. Handle pending and terminal ready/omitted/failed/expired responses. No GET configuration or PNG fallback.

Android multipart uses `Expect: 100-continue` before consuming the native MP4 stream. The system HTTP client may reconnect before the body; add no SDK retry loop. Upload servers and proxies must handle this handshake. Keep JSON/iOS/web behavior, inferred boundaries and storage credential isolation unchanged.

Read-only currentFPS:number|undefined reads existing native selected-rate state, not measured/encoded/delivered throughput. Inactive/backgrounded/unavailable/destroyed or failed native reads yield undefined. Do not add a sampling timer/upload or bridge calls after destroy.

## Offline local preview

The concrete recorder exposes `preview(): Promise<ReplayPreview>`, with optional uri/omitted, byteSize/width/height/durationMs and idempotent release(). It never submits an event, invents a receipt or contacts the service. One pending/borrowed preview uses the existing worker, four lease slots, byte budgets and 60-second lifetime. Optional capture failures resolve omissions. Clear/destroy/runtime reload/expiry invalidate borrowed native URIs. Hosts copy before release with their existing file API; the SDK must not own player dependencies or delete the host copy. Preserve cleanup and stale-result handling when a preview is canceled/replaced. onCollected JSON remains binary-free; its separate optional PNG argument is absent for replay and never contains video.

## Native and packaging

NativeRelayReplay spec/RelayReplaySpec bind thin Swift/ObjC++ and Kotlin adapters. Capture/mux are canonical native sources: stage iOS VideoRecorder.swift/resources and Android capture/encoder/buffer/plain provider only. Do not include native SDK HTTP delivery, duplicate encoders, base64 or JS file reads. Native capture returns a temporary MP4 URI and byte size. Keep it valid until JS networking finishes, release on completion/expiry/cancel and invalidate all leases on runtime reload.

Use RN >=0.86.3 <0.87, React ^19.2.3 and New Architecture; Expo Go/Legacy Architecture and native-package browser use are unsupported. Android minimum is API 24 with recording26+; iOS minimum is 15.1, with Xcode 16.1+ for RN 0.86.3 tooling. Hosts may raise OS minimums. Native bindings support only iOS/Android; React Native Windows/macOS are unsupported. Respect protected/background content and privacy generations. Local recorder failures are omissions; callbacks/cleanup must not throw through the app. Preserve required manifests/notices; no new dependencies or permissions.

Build/type/unit/Codegen/pack checks require both native consumer builds from archives without sibling sources. Run Android/iOS sequentially and verify binary MP4 content, ownership, retry and cancellation. Tests, scripts and native build dependencies are not packed. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish without instruction.
