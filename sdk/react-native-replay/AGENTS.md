# React Native replay agent guide

Use this addon only when the developer explicitly requests replay. Reading this guide does not request recording. Otherwise, integrate the basic SDK and skip this addon's installation, imports and configuration. Preserve existing replay that the developer has explicitly requested.

Read [README.md](README.md) and the host instructions. This optional package extends @feedbackrelay/react-native without adding encoders to core.

## Public integration

Install @feedbackrelay/react-native and @feedbackrelay/react-native-replay from npm. Browser replay is selected automatically through the same import. Contributors use the README's archives for unpublished changes. Native sources/resources and the browser entry are included; do not add standalone Swift/Kotlin packages or install a separate web SDK.

Version `0.1.4` includes the Android multipart upload fix. Upgrade core and this addon together and rebuild native targets; a JavaScript reload is insufficient. Versions through `0.1.3` use the earlier `100 Continue` workaround. Local source changes still need matching archives.

Use Node.js 26/npm for this checkout's build and packaging commands; Node is a development tool, not a device/browser requirement.

For unpublished source, run `node sdk/scripts/prepare-npm.mjs /absolute/empty/output` from the repository root. Install its matching web/core/addon archives together in a host so exact unpublished dependencies resolve locally. Ordinary registry installs resolve the web dependency automatically.

`createReplayRecorder({fps?:'auto'|number})` returns a RelayReplayProvider. Default/invalid FPS is automatic, starting 1 and adapting 1–5; valid integer 1–10 is fixed. Duration is always 10 seconds. Pass `replay: recorder` at core client creation; reuse only across the same normalized backend/team/app. Different relays/keys may share that binding. Core infers appId from native identity or browser origin unless overridden. The existing screenshot boolean ceilings both PNG/replay. A replay client never falls back to PNG. Expo Web/React Native Web use the same imports without host `.web` adapters. The default/browser export supports imports and recorder construction during SSR; browser sends/recording require a browser document. Explicit react-native/main entries remain native. Keep React/RN peers optional for browser-only installs while retaining native version/New Architecture requirements.

The host owns UI/error handlers. No gestures, audio, polling endpoints or automatic app error interception. Context updates do not erase history. Identity changes require host cancellation, recorder.clear and context/retry replacement. Client.destroy detaches one owner; recorder.destroy is terminal. Native capture ownership releases after the last enabled client detaches, holding exclusivity until a retiring media worker settles. The original recorder may reattach later. Do not promise competing recorders automatically resume or switch.

History is up to ten seconds; startup/keyframes/budgets can shorten it. Apple guideline 2.5.14 requires host-owned explicit consent and recording indication. Do not enable attachment before those are in place; add no consent UI to this SDK.

## Lifecycle and transport

Keep automatic-rate behavior and threshold changes aligned with the [automatic FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules). Do not claim identical iOS/Android/web policies or equate the selected target with measured throughput.

Opaque core hooks attach/freeze/accepted/cancel/detach must stay synchronous and cheap. Freeze pins existing compressed history before the event network request. Event-associated export/upload starts only after the durable receipt; an explicit local preview can mux/export before any send and never uploads. Never await media from core or change a successful event receipt because replay failed. The core onCollected observer carries JSON and an optional PNG (absent for replay); never put video bytes, URIs or status into it.

Keep one actual media worker, at most 4 leases, 60-second frozen lifetime and 30-second jobs. Ordinary main/sidechannel failure retains the original clip for explicit same-ID retry; never retry automatically or capture new history on an unknown retry. Capture-disabled retries discard prior image use without renewing lease lifetime. Cancellation holds the worker until the actual read/export settles, and normal lease release waits for that settlement. Explicit clear/detach/destroy, expiry or runtime reload can revoke native URIs immediately. Never finalize a canceled upload or start replacement work before its request settles; add no Promise.race that bypasses worker ownership.

Sidechannel: POST same relay URL + /replays, body {protocolVersion:1,submissionId,video:{mimeType:'video/mp4',byteSize,width,height,durationMs,startedBeforeEventMs,endedBeforeEventMs}} or omitted reason. Only pending+upload response permits binary multipart fields+file; storage has no key. Complete with POST /replays/{id}/complete body{}. Handle pending and terminal ready/omitted/failed/expired responses. No GET configuration or PNG fallback.

Android multipart reuses the core SDK's native transport backed by React Native's existing OkHttp dependency. Each body write opens a fresh URI stream and enforces the inspected length. Preserve normal HTTP connection recovery without an SDK retry loop. Do not add Expect/Connection headers, duplicate upload code, global fetch patches or URL-origin routing heuristics. Keep generated boundaries, binary URI uploads, JSON/iOS/web transports and storage credential isolation unchanged.

Read-only currentFPS:number|undefined reads existing selected-rate state, not measured/encoded/delivered throughput. Inactive/backgrounded/unavailable/destroyed or failed native reads yield undefined. Do not add a sampling timer/upload or bridge calls after destroy.

## Offline local preview

The concrete recorder exposes `preview(): Promise<ReplayPreview>`, with native uri or browser video Blob, omitted reason, byteSize/width/height/durationMs and idempotent release(). It never submits an event, invents a receipt or contacts the service. One pending/borrowed preview uses the existing worker, four lease slots, byte budgets and 60-second lifetime. Optional capture failures resolve omissions. Clear/destroy/runtime reload/expiry invalidate borrowed native URIs. Native hosts copy before release with their existing file API; browser hosts create/revoke their own display URLs. The SDK creates no object URLs or player UI and must not delete a host copy. Preserve cleanup and stale-result handling when a preview is canceled/replaced. onCollected JSON remains binary-free; its separate optional PNG argument is absent for replay and never contains video.

## Native and packaging

NativeRelayReplay spec/RelayReplaySpec bind thin Swift/ObjC++ and Kotlin adapters. Capture/mux are canonical native sources: stage iOS VideoRecorder.swift/resources and Android capture/encoder/buffer/plain provider only. Do not include native SDK HTTP delivery, duplicate encoders, base64 or JS file reads. Native capture returns a temporary MP4 URI and byte size. Normal upload cleanup releases its lease after the request settles; explicit lifecycle cleanup may revoke it sooner. Invalidate all leases on runtime reload.

Native targets use RN >=0.86.3 <0.87, React ^19.2.3 and New Architecture; Expo Go/Legacy Architecture are unsupported. Android minimum is API 24 with recording on API 26+; iOS minimum is 15.1, with Xcode 16.1+ for RN 0.86.3 tooling. Hosts may raise OS minimums. React Native Windows/macOS are unsupported. Browser replay API floors are Chrome/Edge 94, Safari/iOS Safari 16.4 and desktop Firefox 130; Firefox Android replay is unavailable. Require a secure context and runtime H.264 validation. Reuse canonical DOM exclusions/lazy rendering and browser replay without native imports or permission requests. Respect protected/background content and privacy generations. Local recorder failures are omissions; callbacks/cleanup must not throw through the app. Preserve required manifests/notices; no new codec dependencies or permissions.

Build/type/unit/Codegen/pack checks require both native consumer builds from archives without sibling sources and browser/SSR entry checks. Reuse the matching web dependency instead of maintaining a second browser encoder/delivery implementation. Run targets sequentially and verify binary MP4 content, ownership, retry and cancellation. Tests, scripts and native build dependencies are not packed. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish without instruction.
