# Browser test app

A small TypeScript/Vite consumer of `@feedbackrelay/web` from npm. Its forms and controls are app-owned. It includes plain HTML, enhanced FormData, ordinary JSON and diagnostic paths. Use synthetic data only.

## 1. Set up

Install Node.js 26/npm. Browser core API floors are Chrome/Edge 93+, Firefox 92+ and Safari/iOS Safari 15.4+. Replay needs WebCodecs plus a working H.264 encoder on HTTPS/localhost: Chrome/Edge 94+, desktop Firefox 130+ or Safari/iOS Safari 16.4+ are API floors. Firefox Android cannot record replay. Capability floors are not device/browser runtime certification. For delivery tests, start the [local endpoint](../server/README.md) in a separate Terminal. Local video preview does not require it. From this app folder:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm ci
npm run dev
```

The app targets npm `0.1.2`. `npm ci` installs locked dependencies; `npm run setup` downloads the SDK version selected in its manifest. For your own app, use `npm install @feedbackrelay/web`.

Open [http://127.0.0.1:4174/](http://127.0.0.1:4174/). Leave Vite running and stop it with Control+C when done. Port 4174 is fixed because the endpoint allows that browser address. Only `teamId`, `relayId` and `publishableKey` are required; optional `appId` overrides the inferred browser origin.

## 2. Try the paths

1. Keep base URL `http://127.0.0.1:8787` and Apply connection. This creates a client; requests begin only when sending.
2. Submit the **Plain HTML form**, including its multipart button. It navigates to a JSON receipt and works without JavaScript. Return to the app afterward.
3. Submit **Form with SDK delivery**. The app sends real multipart FormData, strips reserved service fields and remains on the page. Repeated fields and binary files remain separate parts on the wire.
4. Choose `contact` and a JSON/error/circular/special sample, then Send. The same API call detects the input. Errors/cycles normalize automatically; File/Blob or FormData follow the multipart path. Oversized valid JSON must fail instead of truncating.
5. Try `fail-once` and manual same-ID Retry; `wait` and Cancel; `upload-fail` with replay off, then retry without capture. Inspect the app's collected-data records and their separate delivery status/receipt.
6. Exercise two relays, the five-send concurrency control, context Set/Clear, per-send override and Destroy. Apply creates a replacement client afterward.

The app keeps the latest five collected JSON records and displays the latest actual PNG separately using the observer's Blob. A new replay Send starts local video preview from existing history before delivery completes. Same-ID retries retain original media instead of freezing newer history. Every SDK path, including enhanced forms and retries, uses the observer. No extra capture or server echo is used, and local media remains on delivery failure. JSON contains descriptors, not bytes/SDK URIs. Invalid input/early cancellation may produce no collection; unavailable/prohibited capture shows no stale media. Plain HTML has no SDK observer or local media.

Use the [complete checklist](../TESTING.md) for expected results. All SDK options are local; sends do not fetch settings. The server still validates received requests. For optional remote debugging, open [accepted records/request history](http://127.0.0.1:8787/_test/submissions) manually; the app does not fetch them.

Replay is opt-in: select Record a local replay, choose auto (1–5 FPS) or fixed 1–10 FPS, then Apply. Move or scroll for a few seconds before Send. The shared recorder keeps at most 10 seconds, replaces PNG capture and uploads video after the event receipt. Inspect replay separately from the event receipt. The fixture reports pending/ready/omitted states, but failed best-effort requests can leave pending or no record. See the [state checklist](../TESTING.md#optional-local-replay). Clear replay history and Destroy replay recorder test their separate lifecycle. Replay-upload-fail and replay-complete-fail test background media failure without changing the accepted event. Plain HTML never records replay.

The Auto/Fixed · N FPS readout refreshes about once per foreground second and shows unavailable when recording is inactive. It reports the selected capture target, not measured encoded/delivered FPS, and is not uploaded.

Use Preview video after a few seconds of activity to play a local clip without Send; a new replay Send also starts this local preview automatically. It works without the Relay endpoint: no event, receipt or media download is involved. Missing history/unsupported encoding/busy resources show an omission. The app retains one object URL, revokes it when playback is replaced/cleared and marks the player private. Battery displays Unavailable; no browser battery request is made.

Public/private/password regions test DOM capture exclusions. The results area is private too. Plain HTML submits only its named fields/files. It does not collect SDK device details or screenshots.

## 3. Rebuild and check

Local SDK edits do not change the installed npm package. Contributors can stop Vite, run `npm run setup:local`, then restart. This installs local archives while preserving manifest/lockfile versions. Run `npm ci` or `npm run setup` to restore installed npm packages. Do not edit node_modules.

```sh
npm run typecheck
npm run build
npm run preview
```

Build writes `dist/`; preview serves that output on port 4174. Stop dev before preview. Run browser/native checks one at a time.

With registry-installed npm `0.1.2`, this app's TypeScript/Vite build passed. Browser checks confirmed plain HTML submission with JavaScript disabled, Unicode URL-encoded text, binary multipart files, enhanced FormData with repeated fields and local JSON/PNG previews.

The separate Expo Web consumer passed twelve scenario groups each in Chromium/WebKit through the React Native package imports. WebKit also decoded/played a local MP4 offline with no Relay requests. These are separate consumer checks, not a full standalone-app suite in every engine. Firefox could not launch on this host. The [consumer matrix](../README.md#verification) and [verification record](../../sdk/VALIDATION.md) preserve exact coverage and earlier releases.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Missing SDK package | Run npm ci or npm run setup from this folder before starting Vite. |
| Port 4174 busy | Reuse the existing app or stop its Terminal before starting another. |
| Service unavailable | Start the fixture on 8787 and check its health page/app URL. The separate port-8000 backend uses a different contract; a collected preview is not acceptance. |
| Capture incomplete | Check private markings, local capture controls, replay state and DOM-rendering limitations. |
| HTML page shows JSON | Expected: the plain HTML contract has no success redirect/UI. |
| SDK behavior stale | Check the installed npm version. For local SDK edits, rerun setup:local, then restart Vite. |

Use the [standalone web SDK guide](../../sdk/web/README.md) for your own integration.
