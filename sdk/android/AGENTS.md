# Android agent guide

Integrate the basic SDK by default. Add replay dependencies, imports, configuration or recording only when the developer explicitly requests replay. Otherwise, skip replay sections. Preserve existing replay that the developer has explicitly requested.

Read the host instructions and [README.md](README.md). Reuse the app's Application, Activity and UI.

## Integrate

Use the published Maven Central release: ensure `mavenCentral()` is present in `settings.gradle.kts` under `dependencyResolutionManagement.repositories`, then add `implementation("app.feedbackrelay:relay-sdk:0.1.1")` to the app module's dependencies. For recording, add `implementation("app.feedbackrelay:relay-replay:0.1.1")`; replay brings in the matching core automatically. Sync Gradle and rebuild the app. Follow README's complete local-module setup only for SDK source changes; do not mix local and Maven copies or copy individual Kotlin files. The npm packages serve React Native hosts, not standalone Kotlin apps. The runtime namespace does not change.

The `library` module is the core SDK, namespace `app.feedbackrelay.sdk`, API 24+ (Android 7). Replay can install on API 24–25 but records only on API 26+; unsupported encoders produce omissions, not event failure. This checkout uses compile SDK 36, JDK 17, AGP 8.13.2 and Kotlin 2.2.0. Inspect host plugins before changing versions. Keep normal INTERNET/ACCESS_NETWORK_STATE declarations; add no runtime permissions or dependencies.

Retain `RelayClient(application, RelayConfiguration(teamId, relayId, publishableKey, ...))`. `send(data, activity?, options, callback)` returns a cancellable operation with `submissionId`; its `Result<RelayReceipt>` callback runs once on main. There is no SDK UI, trigger, error hook or settings GET. Client destination and local settings stay fixed.

## Data, errors and files

`send` preserves finite JSON, Char/CharSequence, string-keyed maps, lists, JSONObject/JSONArray and native arrays. Errors, cycles and other non-JSON values become bounded diagnostic summaries automatically. Oversized valid JSON must fail rather than silently truncate. Do not add another send method, converter or diagnostic flag.

Pass caught Throwable directly. Reporting must not replace app recovery. Throwable captures available type/message/stack/cause/suppressed errors. App-defined stored fields, including private backing fields, are best effort; skip getters and private platform internals. R8 can rename or strip fields, so maps provide stable names. Only diagnostic summaries redact common credential keys; exact JSON, context, form data and media are not masked.

RelayFormData append supports text, copied ByteArray, File or Uri with filename/type. Preserve order, repeated names and binary bytes. Reject caller `_relay_` fields; append `_relay_metadata` JSON with `kind: data` and no `data`. Use generated multipart boundaries and per-file MIME types. Keep caller files and existing URI grants readable/unchanged through completion and retry; never delete caller files.

Local `RelayUploadLimits` default to 10 files, 3 MiB each and combined. Validate safe nonnegative integers; any zero disables files, including empty files. Check counts and sizes before reads or media capture. The server must enforce its own limits.

## Delivery and lifecycle

POST to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. JSON envelopes use application/json; form data uses multipart. PNG screenshots keep the separate `/uploads` flow. Keep UUID submission IDs, four active sends per client, cancellation, late-result cleanup and immutable receipt validation.

Save original input/context/files and ID for manual retry on the same client. New occurrences omit the ID. Clear saved retries when replacing a client. Retire screen operations when needed, but do not destroy an Application-owned client on rotation. Backgrounding does not cancel ordinary network delivery. `destroy()` cancels owned work and permanently retires that client.

Collect diagnostics best effort. Honor FLAG_SECURE before/after capture. Preserve the five-second capture budget and actual bitmap resource gate: cancelling a callback does not release a still-running PixelCopy/PNG allocation. Contain ordinary operational/callback failures in the existing result path; never fabricate a successful receipt. Invalid configuration/context remains explicit. Add no logs, error UI or automatic retries.

## Local collection preview

Use optional per-send `onCollected(json, png)` for local inspection before ticket/upload/event requests. Emit it once after collection/file preparation/PNG and validation. JSON remains `{submission, formData?}` with ordered text/file descriptors, no binary/SDK URI/key; explicit caller data/context remain. Supply the actual selected PNG separately, absent when no capture or replay is configured. Reuse capture, never recapture or change transport. Kotlin uses `(String, ByteArray?) -> Unit` on main. Detach/copy the PNG only when an observer is present; host mutation must not alter transport bytes.

Contain observer errors and recheck cancellation afterward. No observer means no extra preview serialization/copy. Supply it again for retries. The host owns local data/image UI and cleanup; no server echo or receipt is needed for a preview. Optional video uses recorder.preview separately, not this callback.

## Optional replay

Keep automatic-rate behavior and threshold changes aligned with the [automatic FPS rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules). Do not claim identical iOS/Android/web policies or equate the selected target with measured throughput.

The separate `replay` module, package `app.feedbackrelay.replay`, depends on core. It installs on API 24 but records only on API 26+. `RelayReplayRecorder(application, fps = null)` implements the tiny core provider interface. Null or invalid fps uses automatic 1–5 FPS; valid fixed fps is 1–10. History is fixed at ten seconds. Public `clear()` erases owned history/media/jobs; `destroy()` also releases resources permanently.

Replay replaces PNG when configured. Freeze media at invocation; submit the event first. Only a validated event receipt starts the asynchronous `/replays`, direct binary upload and `/replays/{id}/complete` side channel. Media failure never changes the receipt. Ordinary event or media-delivery failure retains its original lease for the original 60 elapsed seconds; explicit retry without a live lease omits replay instead of recording a new screen. Local screenshot restrictions also prohibit replay.

Keep PixelCopy -> GLES -> platform H.264 encoder -> encoded ring -> MediaMuxer MP4. Use actual timestamps, Baseline/no B frames and observed keyframes. Clips can be shorter than ten seconds. No MediaProjection, gestures, audio, new assets, libraries or permissions. Stop/reset rolling capture on background, window change or protection; preserve already-frozen safe submissions. Ignore late captures.

Share recording only within the same Application/backend/team/app identity and FPS policy. Keep the 2 MiB ring, 8 MiB SDK-controlled retained budget, four media leases, one codec thread and one bounded upload worker. Encoder/GPU allocations are additional. Jobs have 30 seconds total; leases have 60 elapsed seconds from invocation with no extension. Cancel readers before deleting SDK files, and keep resources reserved until running jobs release them. Clear frames/file references and timer callbacks on cleanup. Keep clips in the private relay-replay cache with expiry/UUID names; startup pruning deletes only expired SDK names there, without file timestamp reads.

Context changes alone do not erase shared recording. At logout, the host cancels old-user work, calls `recorder.clear()`, clears identity context and discards saved retries.

React Native stages `RelayReplayCapture.kt`, `ReplayEncoder.kt`, `ReplayBuffer.kt` and core `RelayReplayProvider.kt`; keep those independent of the native HTTP facade. `RelayReplayRecorder.kt` and `ReplayDelivery.kt` provide Kotlin-side media delivery.

Read-only recorder.currentFps:Int? exposes the existing selected capture target, not measured/encoded/delivered FPS. Return null when inactive/backgrounded/unavailable/destroyed; add no sampling timer or uploaded field.

## Offline local preview

The optional recorder's `observe(activity)` binds a currently foreground Activity; call it from the host's onResume so preview does not require a first send. `preview(callback: (RelayReplayMedia) -> Unit): AutoCloseable` exports current history without event/receipt/HTTP. The main-thread callback receives file/omitted, byteSize, dimensions, duration/offsets/expiry and release()/close(). Read borrowed byteSize before release. The returned handle cancels only that preview; close it on replacement/onPause. One pending/held preview shares the existing worker, lease slots, byte limits and 60-second lifetime. Copy its borrowed file off main into host-owned cache before releasing in finally; then play the copy on main. The host deletes its own copies. Clear/destroy/expiry invalidate SDK clips; pending cancellation must complete once. Add no VideoView/player dependency to the SDK. Native batteryLevel remains a collected 0–1 fraction, with unavailable readings absent rather than 0.

## Verify changes

Edit canonical sources in library/replay, preserving notices and resources. Follow the README's serial unit/lint/AAR and single-device checks. Use real MP4 extraction tests for encoder changes, plus secure-window, cancellation, retry and cleanup coverage. Keep tests/examples/build output outside runtime packages. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish unless requested.
