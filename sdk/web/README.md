# Relay for web

Send your own form values, JSON or diagnostics from a browser. The SDK is framework-neutral and displays no UI. Imports are safe during server rendering; sending requires a browser document.

For a plain HTML form, skip package installation and use [the HTML example](#plain-html-without-javascript). It needs no script. Use the JavaScript SDK below when you need app metadata, diagnostics or backend-permitted screenshots.

## Before you start

You need a compatible API URL, team ID, relay ID and publishable key. The default URL is `https://api.feedbackrelay.app`; this repository does not deploy that production backend or create credentials. Set `baseUrl` for another compatible service.

A client always sends to its configured team/relay. Reuse it for repeated sends; create another client for another destination. Up to four sends can run at once per client.

## 1. Install

Use Node.js 26/npm for this checkout's build tools. The browser needs ES modules, fetch, FormData, Blob, AbortController and Web Crypto. No React or other UI framework is required.

```sh
cd "/path/to/relay-sdk/sdk/web"
npm ci
npm pack
```

This creates `feedbackrelay-web-0.1.0.tgz`. Install it in your app:

```sh
cd "/path/to/your-web-app"
npm install "/path/to/relay-sdk/sdk/web/feedbackrelay-web-0.1.0.tgz"
```

Replace paths with your actual folders. Repack and reinstall after SDK changes, even if the version is unchanged. `npm pack` does not publish to a registry.

## 2. Create a client and send

```ts
import { createRelayClient, RelaySendError } from '@feedbackrelay/web';

const relay = createRelayClient({
  appId: 'com.example.app',
  teamId: 'your-team-id',
  relayId: 'your-relay-id',
  publishableKey: 'your-publishable-key',
  // baseUrl: 'https://your-compatible-api.example.com',
});

async function sendMessage(message: string): Promise<void> {
  try {
    const receipt = await relay.send({ message, rating: 3 });
    // Show success after the receipt arrives.
  } catch (error) {
    if (error instanceof RelaySendError) {
      // Show failure; retain error.submissionId for explicit retry.
    }
  }
}
```

Call `void sendMessage(message)` from your Submit handler. Creating the client does not send anything. `appId` is a stable source label, such as `my-website`; it is not an authentication check. Optional `appVersion`, `appBuild` and `context` add metadata. `screenshot: false` is a global privacy restriction; omit it only when your app should allow backend-permitted capture.

## 3. Send forms, errors and files

Use your own form, or the HTML example below with id contact. `new FormData(form)` preserves text, repeated fields and selected files as real multipart. Text fields stay strings; use JSON when values should be numbers or booleans. Remove reserved `_relay_` fields before passing an existing HTML form to the SDK; the SDK rejects caller fields with this prefix:

```ts
const form = document.querySelector<HTMLFormElement>('#contact');
if (!form) throw new Error('Contact form is missing.');
form.addEventListener('submit', event => {
  event.preventDefault();
  const values = new FormData(form);
  for (const name of [...values.keys()]) {
    if (name.startsWith('_relay_')) values.delete(name);
  }
  void relay.send(values).then(
    receipt => { /* Show success. */ },
    error => { /* Show failure; keep values for manual retry. */ },
  );
});
```

Send an Error directly from your existing error handler. Do not stringify it or replace the app's own error recovery:

```ts
try {
  // Your app action.
} catch (appError) {
  try { await relay.send(appError); }
  catch (sendError) { /* Reporting failed; keep normal app recovery. */ }
}

const details: Record<string, unknown> = { screen: 'Checkout' };
details.self = details;
await relay.send(details);
```

Diagnostic input preserves available Error name/message/stack/cause/code and own data, plus dates, maps/sets, bigint and binary length. Ordinary getters and custom `toJSON`/`toString` are skipped; proxies/error formatters can still run host code. For exact application data, use plain JSON with `send` instead.

A File or Blob can be sent directly, or added to FormData:

```ts
const attachment = new Blob(['Example notes'], { type: 'text/plain' });
const values = new FormData();
values.append('tag', 'one');
values.append('tag', 'two');
values.append('attachment', attachment, 'note.txt');
await relay.send(values);
// Or: await relay.send(attachment); // Field name: file.
```

The SDK snapshots entries without changing your FormData. File/Blob bytes are immutable and are not read into JSON/base64. `_relay_metadata` is added internally; your caller fields may not start `_relay_`. Screenshot upload remains separate from these attachments. Empty file parts count too, including an unselected file input's empty part; remove it in your host only if you intend to omit it.

## 4. Retry, cancel and clean up

Keep failed input in your app state. An explicit retry passes that same input and `error.submissionId`; a new submission omits the option:

```ts
const input = { message: 'Checkout did not respond' };
let retryId: string | undefined;
try { await relay.send(input); }
catch (error) {
  if (error instanceof RelaySendError) retryId = error.submissionId;
}
async function retryLastFailure(): Promise<void> {
  if (!retryId) return;
  await relay.send(input, { submissionId: retryId });
  retryId = undefined;
}
```

Call `retryLastFailure()` only from your Retry action and handle its rejection in the UI. File retries also require the original files to remain readable. The SDK does not call it automatically.

```ts
const controller = new AbortController();
const pending = relay.send({ message: 'Example' }, {
  signal: controller.signal,
  context: { screen: 'Checkout' },
  screenshot: false,
});
controller.abort();
try { await pending; } catch (error) { /* Canceled or already accepted. */ }
relay.destroy(); // Terminal; cancel sends and release this client.
```

Retry only on the same client/relay with the saved input/files and ID; a new occurrence gets a new ID. Clear saved retries when replacing the client. A server may have accepted a request before cancellation or a lost response, so it must return the original receipt for that ID.

## Context

Use `relay.setContext({ screen: 'Checkout' })` to replace stored context, or `relay.clearContext()` to empty it. The per-send `context` option replaces it for one send. Context must be valid JSON; invalid values leave the previous context unchanged. Values are copied when sending; later changes affect future sends. Cancel old-user sends before clearing identity context on logout.

## Plain HTML without JavaScript

No npm package, JavaScript or script tag is needed. Add a normal form using the relay URL as its action. Your browser navigates to a JSON receipt/error; there is no redirect or hosted success UI.

A deployed compatible service must support this HTML contract. This repository does not deploy the production Relay backend. Replace the example address/IDs/key with values for your service.

```html
<form id="contact" method="post" enctype="multipart/form-data" action="https://api.feedbackrelay.app/v1/sdk/teams/YOUR_TEAM/relays/YOUR_RELAY">
  <input type="hidden" name="_relay_key" value="YOUR_PUBLISHABLE_KEY">
  <label>Email <input name="email" type="email" required></label>
  <label>Message <textarea name="message" required></textarea></label>
  <label>Attachment <input name="attachment" type="file"></label>
  <button type="submit">Send</button>
</form>
```

URL-encoded fields and real multipart file parts are supported. Add `enctype="multipart/form-data"` and a named file input for attachments. Repeated names are preserved; no SDK diagnostics or screenshot are added. Empty file parts count toward backend limits; do not render a file input when uploads are disabled. `_relay_` names are reserved. Native HTML resubmission creates a new occurrence; it does not have the SDK's explicit retry ID.

## Screenshot privacy

Web lazily loads html2canvas only when capture is permitted. It approximates the visible viewport and may miss unsupported CSS, cross-origin assets, video or canvas. It never requests screen sharing.

Mark sensitive regions with `data-relay-private`, or configure `privateSelectors: ['.account-details']`. Password inputs and all iframe content are excluded. Exclusions also cover open shadow roots; a private slot omits its owning component. Rendering uses a clone and leaves the live page unchanged, though existing page assets may be fetched. Masking is an aid, not a guarantee that every secret is excluded.

Capture failure or an expired capture budget sends without an image. Drawing cannot always be interrupted; late images are ignored. An image upload failure fails the send. For `screenshot-too-large`, your UI can offer a retry with capture disabled and the same submission ID.

Browser details include viewport, language, screen/input preferences and coarse hardware/network hints where exposed. Native OS/model, battery and available RAM are not collected by the web SDK. No persistent device ID, location, clipboard, logs or disk scan is collected. See the [field reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md#device-information-and-units) for exact readings and units.

## Service configuration

HTTP Content-Type follows the request body: strings, JSON and automatic diagnostics travel inside a JSON envelope as `application/json`. FormData uses `multipart/form-data` with a boundary added by the SDK or transport. File parts keep their own MIME type, such as `text/plain` or `image/png`. Do not override the multipart header yourself.

Every send uses `GET` and final `POST` at `/v1/sdk/teams/{teamId}/relays/{relayId}`, with header `X-Relay-Key`. The default service base is configurable. GET must return:

```json
{
  "schemaVersion": 2,
  "enabled": true,
  "screenshotEnabled": true,
  "uploadLimits": {
    "maxFiles": 2,
    "maxFileBytes": 1048576,
    "maxTotalFileBytes": 2097152
  }
}
```

`schemaVersion`, `enabled` and `screenshotEnabled` are required. The optional `uploadLimits` example allows two files, 1 MiB each and 2 MiB combined. All three limit values must be nonnegative safe whole numbers.

If a valid, enabled response omits limits, defaults are 10 files, 3 MiB (3,145,728 bytes) each and 3 MiB combined. Backend limits can raise or lower these defaults. Any zero disables file parts, including empty files. Null/incomplete/invalid limits reject the response. Failed requests and disabled relays never permit a fallback submission.

After GET, the SDK checks file count and sizes before reading contents, capturing or uploading. The service must also check the received bytes; client checks are not abuse protection.

The send result is a receipt with `id`, `submissionId` and `receivedAt` (Swift spells the second field `submissionID`). The [API reference](https://github.com/apal21/relay-sdk/blob/main/sdk/CONTRACT.md) defines the full server contract.

## Limits and data handling

| Resource | Limit |
| --- | --- |
| JSON data / context | 64 KiB each; 32 levels and 10,000 values |
| Diagnostic summary | 32 KiB; 8 levels, 500 nodes, 50 entries/container, 8 KiB strings; best-effort 25 ms inspection budget |
| Final JSON or multipart metadata | 128 KiB |
| Multipart structure | 1,000 caller parts; 64 KiB field names/text |
| Field name / filename / MIME | 128 / 255 / 127 UTF-8 bytes |
| Screenshot | 8 MiB; five-second capture budget, late images ignored |

Sizes use encoded UTF-8 bytes; KiB/MiB use 1,024-byte units. These resource limits are separate from backend file allowances. Custom objects can run app code during inspection; the time budget cannot forcibly stop that code.

Only diagnostic summaries redact common credential keys. Exact JSON, form fields/files and context are not redacted. Secrets inside strings, stacks or screenshots are not detected. Send only data your app intends to share.

Publishable keys identify submission scope, not app authenticity. The service must enforce access, size and rate limits. Licensing stays `UNLICENSED`.

## Development checks

From this SDK folder:

```sh
npm run typecheck
npm test
npm run test:package
npx playwright install chromium firefox webkit
npm run test:browser -- --workers=1
```

Run checks serially. The package check verifies included files and importing without browser globals (server rendering). Browser checks require installed browser runtimes. The optional renderer and its notices ship; tests, declarations and documentation are not executed as app runtime code. See [AGENTS.md](AGENTS.md) for agent integration rules and [verification](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md) for recorded limits.
