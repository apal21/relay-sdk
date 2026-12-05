# Flutter replay agent guide

Use this addon only when the developer explicitly requests replay. Reading this guide does not request recording. Otherwise, integrate the basic SDK and skip this addon's installation, imports and configuration. Preserve existing replay that the developer has explicitly requested.

Read host instructions and [README.md](README.md). Install core and optional replay with `flutter pub add feedbackrelay:^0.1.0 feedbackrelay_replay:^0.1.0`. Normal integration needs no source checkout or Node/npm preparation. The addon depends on hosted core `feedbackrelay: ^0.1.0`; source overrides belong only to contributor/host configuration. Do not publish a new version without authorization.

## Integrate

Retain `RelayReplayRecorder(fps: 'auto')` and pass it through `RelayClient(replay: recorder, ...)`. The only required client values are teamId, relayId and publishableKey; appId is inferred unless overridden. Use the same Flutter capture source on client/recorder for web and wrap the app's selected subtree in the nonvisual RelayCaptureBoundary. Native capture selects the current engine's host.

Target Flutter 3.44/Dart 3.12 or newer. Native recording needs iOS 15/Android API 26; Android 24–25 must omit video without failing core sends. Browser replay API floors are Chrome/Edge 94, Safari/iOS Safari 16.4 and desktop Firefox 130; Flutter may raise these. Firefox Android replay is unavailable. Require a secure context, WebCodecs and runtime-validated H.264 output. Desktop targets are unsupported. Do not confuse API floors with tested hardware.

Use [Flutter's built-in Kotlin plugin support](https://docs.flutter.dev/release/breaking-changes/migrate-to-built-in-kotlin/for-plugin-authors) and preserve this minimum. Add no old KGP compatibility branches.

SwiftPM and CocoaPods share `ios/feedbackrelay_replay/Sources/feedbackrelay_replay/`, with canonical copies under `Native/`. Keep `ios/feedbackrelay_replay/Package.swift` and the podspec on that single tree. Flutter supplies the sibling `ios/FlutterFramework` engine package; never ship it. Use Xcode supported by the selected Flutter release.

Add no form/player UI, gestures, audio, codec library, global error hooks, runtime permissions or remote settings. Core packages must not include this encoder implementation unless the addon is selected. SDK docs must remain independent of test apps.

## Recording and delivery

Reuse canonical VideoToolbox/AVAssetWriter and PixelCopy/GLES/MediaCodec/MediaMuxer capture sources. Stage the replay privacy manifest from RelayReplay/Resources, including timing reason 35F9.1, and the narrowly scoped WebCodecs/MP4 helper into the prepared package. Never depend on sibling source paths at runtime or hand-edit generated copies. Flutter web reads painted raw RGBA after a completed frame, without DOM reconstruction or a PNG encode/decode. Keep raw capture at most one pixel per logical pixel and 720 pixels on the longer edge, with a five-second waiting budget. The core PNG pixel-ratio improvement does not increase replay resolution.

Load the packaged web helper through Flutter's asset URL resolution so assetBase is respected. The host CSP must permit that script URL. Add no external CDN/codec dependency or runtime engine package.

Keep a ten-second maximum history, auto 1–5 FPS starting at one, fixed integer 1–10, and invalid/zero FPS falling back to auto. Read-only `currentFps` is asynchronous and reports the selected target or null, not measured throughput. Preserve native policy differences and browser capture-cost-only adaptation; add no browser CPU/RAM/battery requests or uploaded vitals/FPS timeline.

Keep one capture in flight, maximum 720-pixel long edge, 500-kbit/s target, real keyframes, monotonic timestamps, 2 MiB ring, 8 MiB retained budget, four leases and one export/upload worker. Release codec/image resources promptly; no raw-image history or continuous disk recording. Skip missed captures rather than queueing them. Evict dependent groups and never retain old frames beyond ten seconds. Format/source/orientation/protection/background changes reset rolling history; discard stale results.

Freeze pre-event history immediately for each occurrence. Attach only after a validated main receipt through /replays, binary upload and /replays/{id}/complete. Media failure never changes the event receipt. Use one immutable attachment per submission ID. Release a newly frozen lease on pre-delivery validation/file-preparation/local-limit failure; retain original history on network/upload/finalization failure. Same-ID retries reuse that history for its original 60 elapsed seconds. Cancelled/unknown/expired history omits replay, never records a new clip for an old event. Each media job has 30 seconds total. No automatic retries, persistent queue or background service.

Share capture only across compatible backend/team/app/FPS scopes, including separate relays. Each client owns its work; detaching one must not destroy shared recording. A capture prohibition wins over recorder configuration, including per-send restrictions. A configured recorder replaces PNG even when unavailable; there is no PNG fallback.

## Preview, cleanup and privacy

`preview()` exports current history with no event/receipt/HTTP. It shares the existing worker/lease/byte budget, with at most one pending/held preview. The result contains media metadata/URI or an omission and asynchronous release(). Native files/web URLs are borrowed until release, clear, destroy or 60-second expiry. Hosts can copy media before release for continued playback and own that copy's cleanup. Add no player dependency to the SDK.

`clear()` discards history, previews and media work; `destroy()` also stops recording permanently. Cancel readers/uploads before deleting owned files or releasing their resources. Runtime/engine invalidation must clean files/listeners and ignore late callbacks. Account context changes alone do not clear recording: hosts must cancel old-user work, clear the recorder and identity context, then discard retry IDs.

Honor Android FLAG_SECURE throughout native capture. Flutter web boundary capture does not implement DOM private selectors or native screenshot masking. Keep privacy manifests and normal network declarations. The host owns required notice, consent and a recording indication; no consent framework is included. Preserve the [Apache license](LICENSE).

## Verify

Prepare canonical sources, then run analysis/unit tests and independent package checks before platform builds, serially. Also run `flutter test --platform chrome test/backend_web_test.dart` for browser initialization recovery. Test missing encoders/protected capture, keyframes/retention/byte budgets, concurrent clients, stale retry history, clear/destroy/cancellation, actual local MP4 playback and upload/completion failure. A successful build or visible player is not proof of playable video, accepted replay or physical-device performance. Use the [shared contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) and report only checks actually run.
