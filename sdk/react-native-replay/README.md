# Relay replay for React Native

Optional video history for `@feedbackrelay/react-native`. The addon records up to the previous ten seconds of your app window, freezes that history when you call `send`, and uploads an MP4 after the event is accepted. Startup, keyframe eviction and resource limits can make a clip shorter. It adds no UI, audio, gestures or automatic error handlers.

The core SDK works without this package. It does not include the recorder or video encoder.

## 1. Install and rebuild

Use React Native `>=0.86.3 <0.87`, New Architecture and compatible React `^19.2.3`. Minimums are iOS 15.1 and Android API 24. Android recording needs API 26; older versions omit video while event delivery continues. RN 0.86.3 iOS tooling requires Xcode 16.1+. Hosts can require higher OS versions. Expo requires a native development/production build; Expo Go and Legacy Architecture are unsupported. Native bindings support only iOS/Android; React Native Windows/macOS are unsupported. Browser targets use the independent web SDK replay entry.

From your app folder, install the core SDK and optional replay addon:

```sh
npm install @feedbackrelay/react-native@0.1.0 @feedbackrelay/react-native-replay@0.1.0
```

Install pods/rebuild using your host's normal native workflow. Expo can use `npx expo run:ios` or `npx expo run:android`. JavaScript reload alone cannot install the module. The package includes its canonical recorder sources and privacy resources; do not install separate Swift/Kotlin replay packages in the same app.

The Android `Stream Closed` upload fix in this checkout is not included in npm `0.1.0`. Published versions are immutable; that fix needs a new release.

## 2. Attach a recorder

For iOS, your host must obtain explicit consent and provide a recording indication as required by [Apple guideline 2.5.14](https://developer.apple.com/app-store/review/guidelines/#software-requirements). The SDK supplies neither consent UI nor an indicator. Attach an enabled replay client only after your app has handled those requirements.

```ts
import { createRelayClient } from '@feedbackrelay/react-native';
import { createReplayRecorder } from '@feedbackrelay/react-native-replay';

const recorder = createReplayRecorder({ fps: 'auto' });
const relay = createRelayClient({
  appId: 'com.example.app',
  teamId: 'your-team-id',
  relayId: 'your-relay-id',
  publishableKey: 'your-publishable-key',
  replay: recorder,
});

function sendMessage(message: string): void {
  void relay.send({ message });
}
```

Call `sendMessage(message)` from your existing Submit/error action; creating the owner should not send a report. Keep both objects in an app owner or React ref. A recorder starts only when attached to an enabled, foreground app client. Share it across clients only when their backend URL, team and app ID match. Each client still has its own relay ID and key. There are no settings GET requests.

Reuse one recorder object. Extra recorder instances omit capture while another owns it. Destroying the owner releases that guard after its active media job settles.

`fps` defaults to automatic: it starts at 1 and adapts within 1–5 based on available resources. An integer 1–10 selects a fixed rate. Invalid values fall back to automatic. History is always ten seconds; there is no duration option.

Read `const selectedFPS = recorder.currentFPS` for the selected adaptive/fixed target. It is undefined when recording is inactive, unavailable, backgrounded or destroyed. This is not measured encoded/delivered FPS. The getter reads existing native state; no SDK timer or uploaded telemetry is added. Refresh your own label only while needed.

**Automatic FPS:** The addon uses the underlying iOS/Android controller, not a separate JavaScript policy. Their cost/resource thresholds differ, and three healthy checks are needed per increase. Auto may remain at 1; a selected rate is not a throughput measurement. See the [exact native rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules).

With `replay` configured, the core never captures PNG, even when video is unavailable. Client/per-send `screenshot: false` prohibits video too. A globally disabled-only client does not start recording.

## 3. Play a local preview before sending

Call `await recorder.preview()` from your own Preview action after a few seconds of foreground recording. It makes no event/upload request and needs no running Relay service. The result contains optional `uri`/`omitted`, `byteSize`, `width`, `height`, `durationMs` and `release()`.

The URI is borrowed. Copy it into your app's own cache with your host's file API **before** calling `release()`, then pass that copied URI to your existing player. Use `try/finally` to release on success or error. Do not play the borrowed URI after release: clear, destroy or its 60-second expiry can remove it. The SDK adds no file-copy or player library. Remove the host-owned copy when playback is replaced/closed; it uses storage outside SDK budgets.

Only one preview can be pending/held at a time, sharing existing lease, worker and byte limits. Missing history, prohibited/unsupported capture or busy resources return an omission. A later send independently freezes event history; a preview is not a receipt or accepted replay. `onCollected` has collected JSON plus an optional PNG argument; a replay client supplies no PNG, and video always uses this separate preview API.

## 4. Understand completion and retry

`await relay.send(data)` waits for the event receipt, not video export/upload. Catch the normal event failure as described in the core guide. Ignored event promises are internally handled. Video work is best effort and never changes a successful receipt or shows SDK UI. The core send's optional `onCollected` callback never includes video; local video preview is separate from post-receipt upload.

A frozen lease lasts at most 60 seconds. Ordinary event/upload failure retains its original history/artifact for an explicit same-client, same-ID retry within that window. The addon never retries automatically. A retry without surviving history reports an omission; it does not record a different moment. Turning capture off on a retry prevents use of an earlier retained clip.

The addon runs one media job at a time, with a 30-second job budget and at most four leases. Cancellation holds file ownership until a running read/export settles. No media bytes or base64 are read into JavaScript; networking uploads a private native file URI.

## 5. Stop or clear recording

```ts
// On logout or another user identity boundary:
// Cancel old-user sends and remove saved retries first.
recorder.clear();
relay.clearContext();

// When permanently removing one client:
relay.destroy();
// When permanently removing the shared recorder:
recorder.destroy();
```

Context changes do not clear video. `clear()` discards history and outstanding clips but leaves attached clients able to record new history. `destroy()` is terminal. Destroying one client detaches only that client's work; other clients sharing the recorder continue.

## Capture and privacy

Only the app's own window is recorded. Backgrounding, unavailable/protected content, unsupported codecs and resource pressure can omit video. Android protected windows are respected. The addon does not request screen-sharing, microphone or storage permissions and records no audio.

Visible app content may contain personal information. Native video is not automatically redacted. Enable it only where your app intends to share that content. No history is persisted as an ongoing recording; private MP4 files exist only for active leases and are removed on completion, expiry or cleanup. System codecs use temporary memory in addition to retained compressed media; peak RAM and CPU overhead have not been benchmarked.

Clips use H.264 in MP4, even dimensions up to 720 pixels per edge and at most 2 MiB. The recorder bounds compressed history/lease reservations at 8 MiB. The iOS privacy manifest documents relative timing access; all capture/muxing uses platform frameworks, with no third-party video library.

## Service requests

After the event receipt, the addon sends `POST /v1/sdk/teams/{teamId}/relays/{relayId}/replays` with `X-Relay-Key`, `protocolVersion:1`, the original `submissionId` and either video metadata or an omission reason. A pending response supplies a binary upload ticket. The addon uploads multipart `video/mp4` without the key on the storage request, then sends `{}` to `/replays/{id}/complete`.

The current source uses `Expect: 100-continue` for Android multipart uploads, checking the connection before reading the MP4 stream. The system HTTP client may reconnect before sending the body; the addon adds no retry loop. Your upload server and proxies must handle this handshake; [S3 POST supports it](https://docs.aws.amazon.com/AmazonS3/latest/developerguide/RESTObjectPOST.html). JSON, iOS and web requests are unchanged.

The backend validates file length, dimensions and timing. Video failures stay separate from event acceptance. See the shared [service contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md).

After a receipt, cancelling the completed send does not stop its separate media job. Destroy that client to cancel its media, or clear the recorder to discard all retained history and media.

## Contributor development

To test unpublished source changes, including the Android upload fix, use Node.js 26/npm and a complete repository checkout to pack the core first, then this addon:

```sh
cd "/path/to/relay-sdk/sdk/react-native"
npm ci
npm pack
cd "/path/to/relay-sdk/sdk/react-native-replay"
npm ci
npm pack
```

Install both generated archives in a separate app:

```sh
npm install "/path/to/feedbackrelay-react-native-0.1.0.tgz" "/path/to/feedbackrelay-react-native-replay-0.1.0.tgz"
```

Reinstall the archives after source changes and restart the bundler. Rebuild when native code changes. Normal app integration uses npm above.

### Checks

```sh
npm run build
npm test
npm run codegen
npm pack
```

Run native consumer checks one platform at a time, installing both packed archives without sibling source folders. Verify actual MP4 upload, protected/background omission, retry expiry, cancellation, file cleanup and runtime reload. Codegen alone does not test a recorder on a device. Licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses. These commands do not publish the package.
