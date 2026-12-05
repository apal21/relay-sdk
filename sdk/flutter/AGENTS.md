# Flutter agent guide

Integrate the basic SDK by default. Add replay dependencies, imports, configuration or recording only when the developer explicitly requests replay. Otherwise, skip replay sections. Preserve existing replay that the developer has explicitly requested.

Read the host's instructions and [README.md](README.md). Use the app's existing UI, lifecycle and error handling. Install `feedbackrelay` `^0.1.0` with `flutter pub add feedbackrelay:^0.1.0`. Normal integration needs no source checkout or Node/npm preparation. Source preparation belongs to the README's contributor section; do not publish a new version without authorization.

Core source version `0.1.1` is prepared but unpublished; installation examples use the current pub.dev release.

## Public integration

Support Android, iOS and Flutter web. The declared baseline is Flutter 3.44/Dart 3.12, native iOS 15/Android API 24. The selected Flutter release may raise OS/browser requirements. No desktop support is promised. Keep package docs independent of repository test apps.

Android plugins use [Flutter's built-in Kotlin support](https://docs.flutter.dev/release/breaking-changes/migrate-to-built-in-kotlin/for-plugin-authors). Preserve the declared minimum; do not add old KGP compatibility branches.

iOS supports SwiftPM (modern Flutter's default) and CocoaPods from the same `ios/feedbackrelay/Sources/feedbackrelay/` tree. Stage canonical code/resources under `Native/`; keep `ios/feedbackrelay/Package.swift` and the podspec aligned. Flutter injects the sibling `ios/FlutterFramework` engine package: never ship that generated package. Use an Xcode version supported by the selected Flutter release.

`RelayClient` requires only `teamId`, `relayId` and `publishableKey`; infer app identity from native bundle/package metadata or browser origin. Optional overrides are `appId`, `appVersion`, `appBuild`, `baseUrl`, context, screenshot, upload limits, capture source and replay. Keep one client per destination. Configuration is local; add no settings GET, refresh, UI, gesture detection, global error hook or queue.

Keep one `send(Object?, ...)` API returning `Future<RelayReceipt>`. Support optional submission ID, context, screenshot restriction, caught StackTrace, cancellation token and collection observer. Receipts expose string `id`, `submissionId`, `receivedAt` and `toJson()`. Validate the response and matching submission ID before success. `RelaySendException` retains code/message/submission ID; keep reporting failure separate from app recovery.

## Data and files

Finite JSON stays exact. Over-limit valid JSON fails rather than being truncated or changed into diagnostics. Context is a strict JSON object; replacement is atomic and per-send context replaces rather than merges. Snapshot input/context before asynchronous work. Preserve the 64 KiB data/context, 128 KiB final JSON and four-active-send limits.

Normalize errors, cycles and non-JSON input automatically with the shared bounded diagnostic markers and credential-key redaction. Accept a caught StackTrace. Dart release builds cannot inspect arbitrary stored object fields: use bounded type summaries instead of mirrors, implicit toJson, getters or unrestricted toString calls. Hosts can explicitly supply selected Maps/conversions. Exact data, context, form parts and images are not redacted.

`RelayFormData` preserves text order, repeats and real binary files. Use `RelayFile.bytes` or an existing readable native file/content URI. Web uses bytes. Never base64 media or embed bytes in diagnostic JSON. Preserve caller files and host grants; never delete caller-owned files. Generate multipart boundaries and per-file MIME types. Reject caller `_relay_` fields and malformed names/metadata. Append one `_relay_metadata` envelope with kind data and no data member.

`RelayUploadLimits` defaults to ten files, 3 MiB each and combined. Any zero disables files, including empty ones. Validate nonnegative safe integer limits and precheck counts/known sizes before reads/capture. The server rechecks actual limits.

## Capture, delivery and ownership

Use canonical native capture/diagnostics through the thin plugin. Select only the current engine's host, honor Android FLAG_SECURE before/after capture and retain five-second/late-result/resource guards. Do not request screen sharing or add media permissions/libraries. Optional failures omit unavailable diagnostics/capture.

Flutter web uses an explicit `RelayCaptureSource` and nonvisual `RelayCaptureBoundary`. Read the painted subtree after a completed frame, without DOM reconstruction. PNG uses the selected Flutter view's pixel ratio capped at 2 and a 1600-pixel maximum longer edge. Raw replay stays at most one pixel per logical pixel and 720 pixels on the longer edge. Do not claim DOM private-selector masking or platform-view coverage. Keep the five-second waiting budget and one renderer operation in flight until it actually settles, including after timeout/cancellation. A boundary is capture infrastructure, not SDK form UI.

Browser replay API floors are Chrome/Edge 94, Safari/iOS Safari 16.4 and desktop Firefox 130; Flutter can raise these. Firefox Android replay is unavailable. Require a secure context and runtime-validated H.264 encoder. CSP must permit the packaged helper at Flutter's resolved asset URL, including a configured assetBase.

POST schema-version-2 envelopes to the fixed team/relay URL with X-Relay-Key. Use JSON for data and real multipart for forms; PNG uses the separate ticket/storage/finalization path. Do not fetch remote configuration. Upload tickets are not arbitrary URLs supplied as report metadata. Upload media without the relay credential.

Emit optional `onCollected(RelayCollected)` once after normalization/file preparation/capture/final validation, before HTTP. Its JSON has descriptors but no key, SDK URI or binary data. PNG is an independent host-owned Uint8List copy; host mutation cannot alter upload bytes. Reuse the selected capture, never recapture. Contain callback throws and returned Future failures without awaiting the observer; recheck cancellation afterward. Omitting it adds no observer-only serialization/copy. No server echo or receipt is needed for local inspection.

Only a validated event receipt is success. PNG upload failure must reject rather than silently drop media. Preserve ID and original input/files for explicit retries on the same client. Keep the bounded capture-permission history for 64 recent new IDs: retries cannot enable originally prohibited capture, and unknown/evicted IDs omit capture. Context/diagnostics are freshly collected per attempt; accepted server payloads stay immutable. Cancellation/destroy releases owned work and ignores stale callbacks, without deleting caller files or recreating retired clients. Never add automatic event retries, global error handlers or SDK error UI.

## Optional replay and privacy

Core contains only the small provider interface; encoders/media workers belong to `feedbackrelay_replay`. Replay replaces PNG even when unavailable. Client-wide capture prohibition cannot be overridden by a send. Do not make a replay failure change an accepted event receipt.

Cancel a newly frozen replay lease when send fails before delivery starts, including input/context/field validation, file preparation or local limits. Preserve the original lease for network/upload/finalization failures within its original 60-second lifetime. Same-ID retries of cancelled/unknown history omit media and must not capture a newer clip.

Reuse canonical Swift/Kotlin sources and required privacy/network resources through packaging; do not maintain hand-edited implementation copies or require sibling folders in a prepared package. Native snapshots are not automatically masked. Hosts manage safe input, disclosure, consent and recording indication. Retain the [Apache license](LICENSE).

## Verify

Run analysis, unit tests, clean package checks and target builds one at a time. Also run `flutter test --platform chrome test/capture_test.dart test/http_web_test.dart`; VM tests skip browser-only HTTP coverage. Cover strict values/errors/cycles, multipart bytes, context snapshots, callback containment, four-send admission, cancellation/late results, retries, protected capture, optional diagnostic failures and temporary-file cleanup. Test a prepared package outside the source checkout. Report build/type checks separately from browser/device/runtime/playback coverage. Use the [shared contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) for protocol details.
