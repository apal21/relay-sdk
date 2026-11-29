# Feedback SDK for the web

`@feedback-sdk/web` uses a backend trigger to open a fixed feedback dialog or send supplied data without UI. The dialog has a text area, optional screenshot preview with Remove, Submit and Close. Device details accompany either report. It works without a UI framework.

Choose a custom asynchronous submission callback or built-in delivery to a compatible feedback API, provided separately. This package is unpublished. It has no external runtime npm dependencies; its bundled screenshot renderer loads only when capture is requested.

For agent-assisted integration, explicitly point your coding agent to [AGENTS.md](AGENTS.md), also included in the npm archive. Instructions inside dependencies may not be discovered automatically from your app's working folder.

## 1. Requirements

Use **Node.js 26**, which includes npm, for the SDK checkout commands below. Node runs development tools in Terminal, and npm installs packages. Visitors to your page only need a browser.

Your web app needs its own `package.json` and a frontend build tool that supports TypeScript and package imports, such as Vite. The browser needs modules, modal `<dialog>`, `Blob` and `AbortController`; built-in delivery also uses `fetch` and `FormData`.

Check Node and npm from any Terminal folder:

```sh
node --version
npm --version
```

In the commands below, replace `/path/to/relay-sdk` with the SDK checkout and `/path/to/your-web-app` with the folder containing your app's `package.json`. Keep the quotes when a path contains spaces.

## 2. Build and install the local package

From the SDK folder:

```sh
cd "/path/to/relay-sdk/sdk/web"
npm ci
npm pack
```

`npm ci` installs the locked development tools. `npm pack` builds the SDK and creates `feedback-sdk-web-0.1.0.tgz`, an installable package archive. It does not publish anything.

Install that archive in your app:

```sh
cd "/path/to/your-web-app"
npm install "/path/to/relay-sdk/sdk/web/feedback-sdk-web-0.1.0.tgz"
```

After SDK changes, repack and explicitly reinstall the archive, even when its version is unchanged. Restart your app's development server afterward.

## 3. Initialize and open feedback

These complete files use a common `index.html`/`src/main.ts` layout. In an existing app with a different layout, add the button and initialization to its page and browser entry file instead.

Create `index.html` in your app's root:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Feedback</title>
  </head>
  <body>
    <button id="open-feedback" type="button">Send feedback</button>
    <p id="feedback-status" role="status"></p>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

Create `src/main.ts`:

```ts
import { createFeedback } from '@feedback-sdk/web';

// Module scripts run after the page's HTML has been parsed.
const button = document.querySelector<HTMLButtonElement>('#open-feedback');
const status = document.querySelector<HTMLParagraphElement>('#feedback-status');
if (!button || !status) throw new Error('Feedback controls are missing.');

const feedback = createFeedback({
  appId: 'com.example.app',
  delivery: {
    baseUrl: 'https://your-api.example.com',
    projectId: 'your-project-uuid',
    triggerId: 'your-trigger-uuid',
    publishableKey: 'your-publishable-project-key',
  },
});

button.addEventListener('click', async () => {
  try {
    const result = await feedback.invoke({ source: 'feedback-button' });
    if (result.status === 'submitted') status.textContent = 'Report sent.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  }
});

window.addEventListener('pagehide', (event) => {
  if (!event.persisted) feedback.destroy();
});
```

Run your app's existing development command. If its `package.json` defines a `dev` script:

```sh
cd "/path/to/your-web-app"
npm run dev
```

Open the address printed by your server. Keep that Terminal running; use another Terminal for other commands, or press Ctrl+C to stop it. Do not open the HTML through `file://`, which cannot resolve the package import.

Replace the four delivery placeholders with values from your running service. Each client uses one trigger ID. Settings load at creation; `invoke` waits for the initial response. With a `form` trigger, press **Send feedback**, enter text and submit. With an `event` trigger, the same call sends its supplied data without UI. `appId` labels the report and does not authenticate your app.

`invoke` returns `{ status: 'presented' }`, `{ status: 'alreadyOpen' }` or `{ status: 'submitted', reportId }`. Only `submitted` confirms acceptance. `open()` remains a form-only convenience and rejects for an event trigger. Form capture starts before SDK UI appears; another call keeps the active draft's original data/options. A second call during an event rejects as busy.

### Send strings, objects or errors

Inside your own error handler, call `await feedback.invoke(error)`. The backend must use `type: 'event'` for submission without a form. No global error listener or automatic error boundary is installed.

Input is copied into `report.data = { type, value, truncated }`. Own data properties and available error name/message/stack/cause/code are preserved; circular/shared values become `$ref` paths. Maps, sets, dates, bigint and special numbers use `$type` markers. Binary input records byte length only. Ordinary getters, `toJSON` and custom `toString` are skipped. Native error formatting and proxies may still execute host/runtime code.

The snapshot stops at 8 levels, 500 nodes or 50 entries per container, limits strings to 8 KiB and encoded data to 32 KiB, and checks a soft 25 ms budget. Larger content sets `truncated: true`. Common credential field names are redacted; secrets inside strings/stacks are not detected. Pass a small plain object for exact control. `context` keeps its separate strict-JSON rules.

An event delivery failure throws exported `FeedbackInvocationError` with `reportId`. Save the original input and that ID; an explicit retry can use `feedback.invoke(originalInput, { reportId })`. Nothing retries or persists automatically. `feedback.close()` or an invocation `signal` cancels pending work cooperatively. The signal remains active while its form is open, including during submission; closing releases its listener. Event screenshot capture follows the backend flag and has no preview; a host/global or per-invocation `screenshot: false` still wins.

## 4. Optional settings

With delivery, the backend controls type, enabled state, screenshot capture and the form's keyboard shortcut. Initialization still accepts app metadata, context and private selectors. Keep those app-specific privacy/context values local.

| Action | API |
| --- | --- |
| Disable capture globally | `feedback.setScreenshotEnabled(false)` |
| Allow capture again | `feedback.setScreenshotEnabled(true)` |
| Open one new draft without an image | `await feedback.open({ screenshot: false })` |
| Replace custom context for future drafts | `feedback.setContext({ screen: 'checkout', userId: 'your-app-user-id' })` |
| Replace context for one new draft | `await feedback.open({ context: { screen: 'help' } })` |
| Reload backend settings | `await feedback.refreshConfiguration()` |

Use opening calls inside an async event handler, as above. Host screenshot disabling and backend screenshot disabling both override an opening's `screenshot: true`. Disabling removes an active image or pending capture. Enabling at the host only permits the backend's setting; it never overrides a backend prohibition or restores a discarded image. `setShortcut` is only available in local mode and throws in connected mode.

Context accepts finite JSON values: strings, numbers, booleans, null, arrays and plain objects nested up to 32 levels. It is copied at opening and is never merged. Later mutations do not change the draft. `clearContext()` affects future drafts; on logout, call `feedback.close()` followed by `feedback.clearContext()` to discard the previous account's active draft too.

Shortcuts work only in the focused, visible document. They ignore editable fields, repeated key events and input-method composition. A two-second cooldown limits automatic openings; an open draft suppresses another opening. Browser or OS shortcuts may intercept the keys. There is no web shake detector or global desktop shortcut.

## 5. Reports and submission

A `FeedbackReport` contains `type` (`form` or `event`), `id`, `invokedAt`, `trigger` (`code` or `shortcut`), `message`, app/SDK identity, diagnostics, copied context, optional normalized `data` and an optional screenshot. Form text is trimmed and nonempty; event `message` is empty. `trigger` is the invocation method; the configured `triggerId` identifies the backend route. App version/build are included when configured.

The screenshot is `{ blob, mimeType: 'image/png', width, height, byteSize }`. A `Blob` holds binary image data; it is not base64 and `JSON.stringify` does not turn it into an image upload. Built-in delivery handles the Blob, or your callback can append it to your own `FormData` request and await that work.

Submit requires nonempty text. While awaiting submission, editing, Submit and Remove are disabled; Close remains available. Successful completion dismisses the form. Failure preserves the draft, image and report ID and permits a manual retry. No persistent queue or automatic retry is added.

### Use built-in delivery

The initialization above uses built-in delivery. Fetch configuration from:

```http
GET /v1/sdk/projects/{projectId}/triggers/{triggerId}
X-Feedback-Key: your-publishable-project-key
```

Return this JSON (use `shortcut: null` to disable keyboard opening):

```json
{
  "schemaVersion": 1,
  "type": "form",
  "enabled": true,
  "screenshotEnabled": true,
  "shakeEnabled": false,
  "shortcut": { "key": "h", "meta": true, "alt": true }
}
```

`type` must be `form` or `event`; the three booleans are required. Event triggers ignore `shakeEnabled` and `shortcut`. For a form, native uses shake and web uses shortcut. `screenshotEnabled` also controls event/error capture. Unknown types/versions and invalid settings leave a new client unavailable. Concurrent refreshes share one request. Settings stay in memory with no polling or disk cache. Failed refreshes keep the last valid settings; disabling or changing type cancels active work. Backend changes are not pushed instantly.

POST report JSON to **that exact GET URL**, with `Content-Type: application/json` and `X-Feedback-Key`. An optional screenshot first requests a ticket at the same URL plus `/uploads`; the SDK uploads binary data to the returned storage URL without the key, then POSTs metadata plus `uploadId` to the trigger URL. Acceptance requires `{ receipt: { eventId, reportId, receivedAt } }` with the matching report ID. The service must deduplicate retries. There are no `/configuration` or `/events` suffixes, and the old `formId` configuration is no longer accepted.

Allow CORS for GET, POST, OPTIONS, `Content-Type` and `X-Feedback-Key`. Supply exactly one of `delivery` or `onSubmit`. The SDK awaits acceptance before dismissing a form or resolving an event submission. Browser cookies are omitted and redirects rejected. Optional `delivery.timeoutMs` defaults to **30,000 milliseconds per request**, including configuration. An image over **8 MiB** preserves the form for removal/retry; an event can explicitly retry with `screenshot: false` and the same report ID.

### Use a custom callback

An `async onSubmit(report, { signal })` must return a Promise. Resolve after your work succeeds; throw or reject to retain the draft for retry. The SDK shows a generic failure rather than exposing your error's private details. Custom callbacks have no SDK-imposed submission timeout.

To use that callback with backend settings, provide `remoteConfiguration` with the same four service fields instead of `delivery`. Do not provide both service options. For backend-free development, provide only `onSubmit`; this local mode always uses the fixed form, defaults to screenshots on and shortcuts off, and accepts local `shortcut`/`setShortcut` settings.

Close aborts the supplied `AbortSignal`, a cancellation notification. Your callback must observe it and pass it to cancellable work, such as your own `fetch`. Cancellation cannot retract completed work or stop a Promise that ignores the signal. Late results cannot reopen or modify a dismissed form.

## 6. Cleanup and framework integration

`feedback.close()` discards the current draft or cancels the current event. A new invocation gets a new ID unless an event retry explicitly supplies one. `feedback.destroy()` also releases listeners, UI and owned resources; it is safe to repeat and is terminal. Create a new client afterward.

Destroy the client when its owning page or component is permanently removed. The `pagehide` handler above preserves it when the browser temporarily caches the page for Back/Forward navigation. Focus returns to the invoking control when that control is still present.

Imports are safe during server rendering. Run browser methods only after the page's DOM is available. In React, create the client in a client-side effect, keep it in a ref and return `() => feedback.destroy()` from the effect. React is not an SDK dependency.

## 7. Capture, privacy and diagnostics

Screenshots use `html2canvas` to approximate the **visible viewport** from the DOM, the browser's representation of HTML elements. They are not operating-system screenshots and never invoke screen sharing. Unsupported CSS, cross-origin assets, video and canvas may render incompletely. Changes during capture can affect the result. There is no asset proxy or media picker.

Capture has a five-second wait budget. Failure or timeout still permits text-only feedback. The renderer cannot interrupt synchronous CPU work on a busy browser thread; late results are ignored and owned resources are released when work settles.

Password controls, SDK UI and elements marked `data-feedback-private` are excluded before cloning, including in open shadow roots. A private `<slot>` excludes its owning shadow component. All iframe content is omitted because nested documents cannot be filtered reliably.

```html
<div data-feedback-private>Exclude this subtree from screenshots.</div>
```

Existing CSS selectors can be supplied at initialization, for example `privateSelectors: ['.account-balance', '#private-details']`. Exclusions can alter the captured layout but do not hide or rewrite live page content. This is explicit filtering, not automatic discovery of personal information. Mark sensitive content or disable screenshots. Removing a preview omits its image and descriptor from later attempts; images remain in memory only for the draft.

The renderer may load the page's existing images or fonts while drawing. Configuration loads at initialization; uploads start after form Submit or an explicit event invocation.

Diagnostics are synchronous snapshots at opening, copied for retries. Optional unsupported, invalid or throwing readings stay absent; collection adds no permission requests, listeners, network probes or dependencies.

| Information | Report fields and meaning |
| --- | --- |
| Browser and layout | `userAgent`, `language`, `online`; `viewport` width/height, scale and aspect-ratio orientation. `online` is a hint, not proof of internet access. |
| Hardware/input hints | `hardwareConcurrency`, `deviceMemoryGiB`, `maxTouchPoints`, `pointer` (`fine`, `coarse`, `none`), `hover`. RAM is a coarse reported bucket, not free memory; concurrency is not CPU load. |
| Screen/visible area | `screenWidth`, `screenHeight`, `screenAvailableWidth`, `screenAvailableHeight`, `colorDepth`; optional `visualViewport` width/height/scale/offsetLeft/offsetTop. Dimensions are CSS pixels; PNG dimensions are image pixels, with capture scale capped at 2. |
| Preferences | `appearance` (`light`, `dark`), `reducedMotion`, `contrast` (`more`, `less`, `custom`, `no-preference`), `forcedColors`; `layoutDirection` only for an explicit root `ltr`/`rtl` attribute. Browser appearance can differ from your app's selected theme. |
| Security/network hints | `secureContext`, `crossOriginIsolated`; `networkEffectiveType` (`slow-2g`, `2g`, `3g`, `4g`), `networkRttMs`, `networkDownlinkMbps`, `networkSaveData`. These passive network estimates do not identify Wi-Fi or the actual mobile radio. |

Browsers may reduce or withhold these values. The SDK does not collect battery, physical network type, Wi-Fi names, site/disk storage, device uptime, permission inventories, high-entropy client hints, full URLs, timezone, location, clipboard, logs, user-assigned device names or persistent identifiers. It does not profile JavaScript memory or intercept network traffic. Identifying values may still appear in screenshots or explicitly supplied text, context and data.

The English dialog follows system appearance and provides labelled controls, keyboard navigation and status announcements. Verify font scaling, focus and screen-reader behavior within your app.

## 8. SDK checks and troubleshooting

Run development checks from the SDK folder:

```sh
cd "/path/to/relay-sdk/sdk/web"
npm ci
npm run typecheck
npm test
npm run test:package
npx playwright install
npm run test:browser
```

`test:package` builds and checks the isolated package and server-rendering imports. Playwright is development-only browser automation. Chromium and WebKit were exercised locally; Firefox acceptance could not run on this host because its runtime failed before loading the SDK. WebKit automation does not certify every Safari release or device. The [verification record](https://github.com/apal21/relay-sdk/blob/main/sdk/VALIDATION.md) provides supplementary evidence.

| Symptom | Check |
| --- | --- |
| `node`, `npm` or a tool is missing | Install the required Node version, reopen Terminal and run `npm ci` in the SDK folder. |
| An app import or script is missing | Check the working folder and install the archive into your app. Use its frontend server rather than `file://`. |
| SDK changes do not appear | Repack, explicitly reinstall the archive and restart your app's server. |
| A screenshot is absent or incomplete | Check capture settings, exclusions and the renderer limits above. Text feedback remains available. |
| Submission remains pending | Your callback's Promise must settle, or you can Close to cancel. Check the API configuration when using delivery. |
| Form does not open | Check the configuration GET response, supported version, key, CORS and `enabled`; retry with `refreshConfiguration()`. |
