# Relay replay for React Native

Optional video history for `@feedbackrelay/react-native` on iOS, Android and web. The addon records up to the previous ten seconds, freezes that history when you call `send`, and uploads an MP4 after the event is accepted. Startup, keyframe eviction and resource limits can make a clip shorter. It adds no UI, audio, gestures or automatic error handlers.

The core SDK works without this package. It does not include the recorder or video encoder.

Version `0.1.2` adds automatic browser support through the same recorder import.

## 1. Install and rebuild

Native targets use React Native `>=0.86.3 <0.87`, New Architecture and compatible React `^19.2.3`. Minimums are iOS 15.1 and Android API 24. Android recording needs API 26; older versions omit video while event delivery continues. RN 0.86.3 iOS tooling requires Xcode 16.1+. Hosts can require higher OS versions. Expo native targets require a development/production build; Expo Go and Legacy Architecture are unsupported. React Native Windows/macOS are unsupported.

Expo Web and React Native Web use these same package imports automatically. No separate web SDK installation or host `.web` adapter is needed. Browser replay API floors are Chrome/Edge 94+, Safari/iOS Safari 16.4+ and desktop Firefox 130+; your host can require newer browsers. Firefox Android replay is unavailable. Recording requires HTTPS/localhost, WebCodecs and a runtime-validated H.264 encoder. The default/browser entry supports imports and recorder creation during server rendering; recording and web sends need a browser document. React/React Native peers are optional for browser-only installs; native hosts still require the versions and architecture above.

From your app folder, install the core SDK and optional replay addon:

```sh
npm install @feedbackrelay/react-native @feedbackrelay/react-native-replay
```

Install pods/rebuild using your host's normal native workflow. Expo can use `npx expo run:ios` or `npx expo run:android`. JavaScript reload alone cannot install the module. The package includes its canonical recorder sources and privacy resources; do not install separate Swift/Kotlin replay packages in the same app.

This checkout prepares npm `0.1.4`; it is not published yet. npm `0.1.3` still uses the earlier `100 Continue` workaround. To test the source fix, install matching core/addon archives and rebuild the native app; reloading JavaScript is not enough.

## 2. Attach a recorder

For iOS, your host must obtain explicit consent and provide a recording indication as required by [Apple guideline 2.5.14](https://developer.apple.com/app-store/review/guidelines/#software-requirements). The SDK supplies neither consent UI nor an indicator. Attach an enabled replay client only after your app has handled those requirements.

```ts
import { createRelayClient } from '@feedbackrelay/react-native';
import { createReplayRecorder } from '@feedbackrelay/react-native-replay';

const recorder = createReplayRecorder({ fps: 'auto' });
const relay = createRelayClient({
  teamId: 'your-team-id',
  relayId: 'your-relay-id',
  publishableKey: 'your-publishable-key',
  replay: recorder,
});

function sendMessage(message: string): void {
  void relay.send({ message });
}
```

Call `sendMessage(message)` from your existing Submit/error action; creating the owner should not send a report. Keep both objects in an app owner or React ref. A recorder starts only when attached to an enabled, foreground app client. Share it across clients only when their backend URL, team and app ID match. Each client still has its own relay ID and key. App identity defaults to the native bundle/package or browser origin; set `appId` explicitly only when you need an override. There are no settings GET requests.

Reuse one recorder object. On native, capture ownership releases after its last enabled client detaches and any running media job settles. The same recorder can attach again later. A competing recorder can omit capture while another owns it; do not rely on automatic takeover.

`fps` defaults to automatic: it starts at 1 and adapts within 1–5 based on available resources. An integer 1–10 selects a fixed rate. Invalid values fall back to automatic. History is always ten seconds; there is no duration option.

Read `const selectedFPS = recorder.currentFPS` for the selected adaptive/fixed target. It is undefined when recording is inactive, unavailable, backgrounded or destroyed. This is not measured encoded/delivered FPS. The getter reads existing recorder state; no SDK timer or uploaded telemetry is added. Refresh your own label only while needed.

**Automatic FPS:** Native targets use their underlying iOS/Android controller; browsers use the shared web controller's measured capture cost and resource bounds. Their thresholds differ, and three healthy checks are needed per increase. Auto may remain at 1; a selected rate is not a throughput measurement. See the [exact rules](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#automatic-fps-rules).

With `replay` configured, the core never captures PNG, even when video is unavailable. Client/per-send `screenshot: false` prohibits video too. A globally disabled-only client does not start recording.

## 3. Play a local preview before sending

Call `await recorder.preview()` from your own Preview action after a few seconds of foreground recording. It makes no event/upload request and needs no running Relay service. The result contains a native `uri` or browser `video` Blob, or an `omitted` reason, plus `byteSize`, `width`, `height`, `durationMs` and `release()`.

On native, the URI is borrowed. Copy it into your app's own cache with your host's file API **before** calling `release()`, then pass that copied URI to your existing player. Do not play the borrowed URI after release: clear, destroy or its 60-second expiry can remove it. On web, your viewer can create an object URL from `preview.video`; revoke that URL when playback ends/replaces. The SDK creates no display URLs automatically. Use `try/finally` to release the preview. The SDK adds no file-copy/player library; host-owned copies, Blob references and URLs use resources outside SDK budgets.

Only one preview can be pending/held at a time, sharing existing lease, worker and byte limits. Missing history, prohibited/unsupported capture or busy resources return an omission. A later send independently freezes event history; a preview is not a receipt or accepted replay. `onCollected` has collected JSON plus an optional PNG argument; a replay client supplies no PNG, and video always uses this separate preview API.

## 4. Understand completion and retry

`await relay.send(data)` waits for the event receipt, not video export/upload. Catch the normal event failure as described in the core guide. Ignored event promises are internally handled. Video work is best effort and never changes a successful receipt or shows SDK UI. The core send's optional `onCollected` callback never includes video; local video preview is separate from post-receipt upload.

A frozen lease lasts at most 60 seconds. Ordinary event/upload failure retains its original history/artifact for an explicit same-client, same-ID retry within that window. The addon never retries automatically. A retry without surviving history reports an omission; it does not record a different moment. Turning capture off on a retry prevents use of an earlier retained clip.

The addon runs one media job at a time, with a 30-second job budget and at most four leases. Cancellation holds the worker until a running read/export settles; normal lease release waits for that settlement. Explicit clear, client/recorder destruction, expiry or runtime reload can revoke native URIs immediately. Native networking uploads a private file URI without reading video bytes into JavaScript; browsers upload the binary Blob. No base64 is used.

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

Only app content is recorded. Native targets capture their own app window; web uses an approximate DOM renderer. Backgrounding, unavailable/protected content, unsupported codecs and resource pressure can omit video. Android protected windows are respected. Browser frames exclude passwords, iframes and `data-relay-private` elements, preserving the live page; CSS/cross-origin content can be missing. The addon does not request screen-sharing, microphone or storage permissions and records no audio.

Visible app content may contain personal information. Native video is not automatically redacted, and browser exclusions cannot detect every secret. Enable recording only where your app intends to share that content. No history is persisted as an ongoing recording; private native MP4 files exist only for active leases and are removed on completion, expiry or cleanup. Browser clips remain binary Blobs. System codecs use temporary memory in addition to retained compressed media; peak RAM and CPU overhead have not been benchmarked.

Clips use H.264 in MP4, even dimensions up to 720 pixels per edge and at most 2 MiB. The recorder bounds compressed history/lease reservations at 8 MiB. The iOS privacy manifest documents relative timing access. Native targets use platform encoders; browsers use WebCodecs and the shared small MP4 writer. No codec binary is bundled.

## Service requests

After the event receipt, the addon sends `POST /v1/sdk/teams/{teamId}/relays/{relayId}/replays` with `X-Relay-Key`, `protocolVersion:1`, the original `submissionId` and either video metadata or an omission reason. A pending response supplies a binary upload ticket. The addon uploads multipart `video/mp4` without the key on the storage request, then sends `{}` to `/replays/{id}/complete`.

Android MP4 uploads reuse the core SDK's native multipart transport and React Native's existing OkHttp dependency. Each body write opens a fresh URI stream and checks its length, so normal HTTP connection recovery does not reuse a closed stream. The SDK adds no `Expect: 100-continue` header or retry loop, and the server needs no special handshake. JSON, iOS and web keep their existing transports.

The backend validates file length, dimensions and timing. Video failures stay separate from event acceptance. See the shared [service contract](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md).

After a receipt, cancelling the completed send does not stop its separate media job. Destroy that client to cancel its media, or clear the recorder to discard all retained history and media.

## Contributor development

To test unpublished source, use Node.js 26/npm and a complete repository checkout. Prepare matching web, core and replay archives together:

```sh
cd "/path/to/relay-sdk"
node sdk/scripts/prepare-npm.mjs "/absolute/path/to/relay-artifacts"
```

The output folder must be empty or nonexistent and outside the checkout. Preparation builds and checks packages one at a time; it does not publish. Install all three matching archives in a separate app, using the filenames in that folder if the source version differs:

```sh
cd "/path/to/your-react-native-app"
npm install "/absolute/path/to/relay-artifacts/feedbackrelay-web-0.1.4.tgz" "/absolute/path/to/relay-artifacts/feedbackrelay-react-native-0.1.4.tgz" "/absolute/path/to/relay-artifacts/feedbackrelay-react-native-replay-0.1.4.tgz"
```

Install the matching web archive alongside core/replay so unpublished dependency versions resolve locally. Normal registry installation resolves the web dependency automatically. Rerun preparation/reinstall after source changes and restart the bundler; rebuild when native code changes.

### Checks

Preparation runs package checks. For focused checks afterward, run these from this SDK folder:

```sh
npm run build
npm test
npm run codegen
npm pack
```

Run native consumer checks one platform at a time, installing both packed archives without sibling source folders. Verify actual MP4 upload, protected/background omission, retry expiry, cancellation, file cleanup and runtime reload. Codegen alone does not test a recorder on a device. Licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses. These commands do not publish the package.
