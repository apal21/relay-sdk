# Android agent guide

Read the host instructions and [README.md](README.md). Reuse the app's Application, Activity and UI.

## Integrate

Planned Maven Central coordinates are `app.feedbackrelay:relay-sdk:0.1.0` and optional `app.feedbackrelay:relay-replay:0.1.0`. They are not published yet; use the README's source-module integration until the release exists. The runtime namespace does not change.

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

## Optional replay

The separate `replay` module, package `app.feedbackrelay.replay`, depends on core. It installs on API 24 but records only on API 26+. `RelayReplayRecorder(application, fps = null)` implements the tiny core provider interface. Null or invalid fps uses automatic 1–5 FPS; valid fixed fps is 1–10. History is fixed at ten seconds. Public `clear()` erases owned history/media/jobs; `destroy()` also releases resources permanently.

Replay replaces PNG when configured. Freeze media at invocation; submit the event first. Only a validated event receipt starts the asynchronous `/replays`, direct binary upload and `/replays/{id}/complete` side channel. Media failure never changes the receipt. Ordinary event or media-delivery failure retains its original lease for the original 60 elapsed seconds; explicit retry without a live lease omits replay instead of recording a new screen. Local screenshot restrictions also prohibit replay.

Keep PixelCopy -> GLES -> platform H.264 encoder -> encoded ring -> MediaMuxer MP4. Use actual timestamps, Baseline/no B frames and observed keyframes. Clips can be shorter than ten seconds. No MediaProjection, gestures, audio, new assets, libraries or permissions. Stop/reset rolling capture on background, window change or protection; preserve already-frozen safe submissions. Ignore late captures.

Share recording only within the same Application/backend/team/app identity and FPS policy. Keep the 2 MiB ring, 8 MiB SDK-controlled retained budget, four media leases, one codec thread and one bounded upload worker. Encoder/GPU allocations are additional. Jobs have 30 seconds total; leases have 60 elapsed seconds from invocation with no extension. Cancel readers before deleting SDK files, and keep resources reserved until running jobs release them. Clear frames/file references and timer callbacks on cleanup. Keep clips in the private relay-replay cache with expiry/UUID names; startup pruning deletes only expired SDK names there, without file timestamp reads.

Context changes alone do not erase shared recording. At logout, the host cancels old-user work, calls `recorder.clear()`, clears identity context and discards saved retries.

React Native stages `RelayReplayCapture.kt`, `ReplayEncoder.kt`, `ReplayBuffer.kt` and core `RelayReplayProvider.kt`; keep those independent of the native HTTP facade. `RelayReplayRecorder.kt` and `ReplayDelivery.kt` provide Kotlin-side media delivery.

## Verify changes

Edit canonical sources in library/replay, preserving notices and resources. Follow the README's serial unit/lint/AAR and single-device checks. Use real MP4 extraction tests for encoder changes, plus secure-window, cancellation, retry and cleanup coverage. Keep tests/examples/build output outside runtime packages. The SDK uses the [Apache License 2.0](LICENSE). Include the license and preserve third-party notices when distributing it. Do not publish unless requested.
