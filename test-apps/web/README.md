# Browser test app

A small TypeScript/Vite consumer of the packed `@feedbackrelay/web` SDK. Its forms and controls are app-owned. It includes plain HTML, enhanced FormData, ordinary JSON and diagnostic paths. Use synthetic data only.

## 1. Set up

Install Node.js 26/npm. Start the [local endpoint](../server/README.md) in a separate Terminal. From this app folder:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm run setup
npm run dev
```

Replace the path with your checkout. Setup builds/packs the current web SDK and installs its archive plus app tools; nothing is published. Open [http://127.0.0.1:4174/](http://127.0.0.1:4174/). Leave Vite running and stop it with Control+C when done. Port 4174 is fixed because the endpoint allows that browser address.

## 2. Try the paths

1. Keep base URL `http://127.0.0.1:8787` and Apply connection. This creates a client; requests begin only when sending.
2. Submit the **Plain HTML form**, including its multipart button. It navigates to a JSON receipt and works without JavaScript. Return to the app afterward.
3. Submit **Form with SDK delivery**. The app sends real multipart FormData, strips reserved service fields and remains on the page. Repeated fields and binary files remain separate parts on the wire.
4. Choose `contact` and a JSON/error/circular/special sample, then Send. The same API call detects the input. Errors/cycles normalize automatically; File/Blob or FormData follow the multipart path. Oversized valid JSON must fail instead of truncating.
5. Try `fail-once` and the manual same-ID Retry; `wait` and Cancel; `upload-fail`, then retry without capture. Inspect accepted records and request order with **Read server records**.
6. Exercise two relays, the five-send concurrency control, context Set/Clear, per-send override and Destroy. Apply creates a replacement client afterward.

Use the [complete checklist](../TESTING.md) for exact expected results. `no-screenshot`, `disabled` and `invalid-config` test backend gates. Settings are fetched on every send; editing [relays.json](../server/relays.json) needs no refresh API.

Public/private/password regions test DOM capture exclusions. The results area is private too. Plain HTML submits only its named fields/files. It does not collect SDK device details or screenshots.

## 3. Rebuild and check

After SDK edits, stop Vite, run `npm run setup` again, then restart. The app installs packed copies; source changes alone do not update them. Do not edit node_modules.

```sh
npm run typecheck
npm run build
npm run preview
```

Build writes `dist/`; preview serves that output on port 4174. Stop dev before preview. Run browser/native checks one at a time. See [SDK verification](../../sdk/VALIDATION.md) for recorded coverage, not a promise of every browser/device.

## Troubleshooting

| Problem | Action |
| --- | --- |
| Missing package/archive | Run setup from this folder before starting Vite. |
| Port 4174 busy | Reuse the existing app or stop its Terminal before starting another. |
| Service unavailable | Start the endpoint on 8787 and check the configured URL. |
| Capture incomplete | Check private markings, client/per-send/backend gates and DOM-rendering limitations. |
| HTML page shows JSON | Expected: the plain HTML contract has no success redirect/UI. |
| SDK behavior stale | Repack/reinstall with setup and reload. |

Use the [standalone web SDK guide](../../sdk/web/README.md) for your own integration.
