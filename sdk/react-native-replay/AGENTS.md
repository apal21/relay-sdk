# React Native replay agent guide

Read [README.md](README.md) and the host instructions. This optional package extends @feedbackrelay/react-native without adding encoders to core.

## Public integration

After the first npm release, install @feedbackrelay/react-native and @feedbackrelay/react-native-replay. Until then, build/install both archives as shown in README.md. Native sources and resources are already included; do not add standalone Swift/Kotlin packages to the same host.

Use Node.js 26/npm for this checkout's build and packaging commands; Node is a development tool, not a device/browser requirement.

`createReplayRecorder({fps?:'auto'|number})` returns a RelayReplayProvider. Default/invalid FPS is automatic, starting 1 and adapting 1–5; valid integer 1–10 is fixed. Duration is always 10 seconds. Pass `replay: recorder` at core client creation; reuse only across the same normalized backend/team/app. Different relays/keys may share that binding. The existing screenshot boolean ceilings both PNG/replay. A replay client never falls back to PNG.

The host owns UI/error handlers. No gestures, audio, polling endpoints or automatic app error interception. Context updates do not erase history. Identity changes require host cancellation, recorder.clear and context/retry replacement. Client.destroy detaches one owner; recorder.destroy is terminal.

History is up to ten seconds; startup/keyframes/budgets can shorten it. Apple guideline 2.5.14 requires host-owned explicit consent and recording indication. Do not enable attachment before those are in place; add no consent UI to this SDK.

## Lifecycle and transport

Opaque core hooks attach/freeze/accepted/cancel/detach must stay synchronous and cheap. Freeze pins existing compressed history before the event network request. Export/mux/upload starts only after the durable receipt. Never await media from core or change a successful event receipt because replay failed.

Keep one actual media worker, at most 4 leases, 60-second frozen lifetime and 30-second jobs. Ordinary main/sidechannel failure retains the original clip for explicit same-ID retry; never retry automatically or capture new history on an unknown retry. Capture-disabled retries discard prior image use without renewing lease lifetime. Cancellation aborts work but holds the worker/file until the actual read/export settles. No Promise.race that starts replacement work while an old file reader still owns resources.

Sidechannel: POST same relay URL + /replays, body {protocolVersion:1,submissionId,video:{mimeType:'video/mp4',byteSize,width,height,durationMs,startedBeforeEventMs,endedBeforeEventMs}} or omitted reason. Only pending+upload response permits binary multipart fields+file; storage has no key. Complete with POST /replays/{id}/complete body{}. Handle pending and terminal ready/omitted/failed/expired responses. No GET configuration or PNG fallback.

## Native and packaging

NativeRelayReplay spec/RelayReplaySpec bind thin Swift/ObjC++ and Kotlin adapters. Capture/mux are canonical native sources: stage iOS VideoRecorder.swift/resources and Android capture/encoder/buffer/plain provider only. Do not include native SDK HTTP delivery, duplicate encoders, base64 or JS file reads. Native capture returns a temporary MP4 URI and byte size. Keep it valid until JS networking finishes, release on completion/expiry/cancel and invalidate all leases on runtime reload.

Use RN >=0.86.3 <0.87, React ^19.2.3 and New Architecture; Expo Go/Legacy Architecture and native-package browser use are unsupported. Android minimum is API 24 with recording26+; iOS minimum is 15.1, with Xcode 16.1+ for RN 0.86.3 tooling. Hosts may raise OS minimums. Native bindings support only iOS/Android; React Native Windows/macOS are unsupported. Respect protected/background content and privacy generations. Local recorder failures are omissions; callbacks/cleanup must not throw through the app. Preserve required manifests/notices; no new dependencies or permissions.

Build/type/unit/Codegen/pack checks require both native consumer builds from archives without sibling sources. Run Android/iOS sequentially and verify binary MP4 content, ownership, retry and cancellation. Tests, scripts and native build dependencies are not packed. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish without instruction.
