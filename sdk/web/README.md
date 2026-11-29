# Feedback SDK for the web

`@feedback-sdk/web` opens a feedback dialog with a fixed text area, an optional screenshot preview with Remove, Submit and Close. Device details accompany the report without adding form fields. It works without a UI framework.

Choose a custom asynchronous submission callback or built-in delivery to a compatible feedback API, provided separately. This package is unpublished. It has no external runtime npm dependencies; its bundled screenshot renderer loads only when capture is requested.

## 1. Requirements

Use **Node.js 26**, which includes npm, for the SDK checkout commands below. Node runs development tools in Terminal, and npm installs packages. Visitors to your page only need a browser.

Your web app needs its own `package.json` and a frontend build tool that supports TypeScript and package imports, such as Vite. The browser needs modules, modal `<dialog>`, `Blob` and `AbortController`; built-in delivery also uses `fetch` and `FormData`.

Check Node and npm from any Terminal folder:

```sh
node --version
npm --version
```

In the commands below, replace `/path/to/cmdh` with the SDK checkout and `/path/to/your-web-app` with the folder containing your app's `package.json`. Keep the quotes when a path contains spaces.

## 2. Build and install the local package

From the SDK folder:

```sh
cd "/path/to/cmdh/sdk/web"
npm ci
npm pack
```

`npm ci` installs the locked development tools. `npm pack` builds the SDK and creates `feedback-sdk-web-0.1.0.tgz`, an installable package archive. It does not publish anything.

Install that archive in your app:

```sh
cd "/path/to/your-web-app"
npm install "/path/to/cmdh/sdk/web/feedback-sdk-web-0.1.0.tgz"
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
  onSubmit: async (report, { signal }) => {
    if (signal.aborted) throw new Error('Submission cancelled');
    status.textContent = `Accepted report ${report.id} locally. Nothing was uploaded.`;
  },
});

button.addEventListener('click', async () => {
  try {
    await feedback.open();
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

Press **Send feedback**, enter text and submit. This callback shows the report ID and resolves immediately; it discards the report without logging, storing or uploading it. `appId` labels the report and does not authenticate your app.

`await feedback.open()` waits for presentation, **not submission**. Capture starts before SDK UI appears. Calls made while opening or editing reuse the active draft and ignore new opening options.

## 4. Optional settings

Screenshots are **enabled** and automatic triggers are **disabled** by default. Initialization also accepts `appVersion`, `appBuild`, `context`, `privateSelectors` and `shortcut`.

| Action | API |
| --- | --- |
| Disable capture globally | `feedback.setScreenshotEnabled(false)` |
| Allow capture again | `feedback.setScreenshotEnabled(true)` |
| Open one new draft without an image | `await feedback.open({ screenshot: false })` |
| Replace custom context for future drafts | `feedback.setContext({ screen: 'checkout', userId: 'your-app-user-id' })` |
| Replace context for one new draft | `await feedback.open({ context: { screen: 'help' } })` |
| Enable an explicit keyboard shortcut | `feedback.setShortcut({ key: 'y', ctrl: true, shift: true })` |
| Disable the shortcut | `feedback.setShortcut(null)` |

Use opening calls inside an async event handler, as above. Global screenshot disabling overrides an opening's `screenshot: true` and removes an active image or pending capture. Enabling it again does not restore a discarded image; a new draft can capture again.

Context accepts finite JSON values: strings, numbers, booleans, null, arrays and plain objects nested up to 32 levels. It is copied at opening and is never merged. Later mutations do not change the draft. `clearContext()` affects future drafts; on logout, call `feedback.close()` followed by `feedback.clearContext()` to discard the previous account's active draft too.

Shortcuts work only in the focused, visible document. They ignore editable fields, repeated key events and input-method composition. A two-second cooldown limits automatic openings; an open draft suppresses another opening. Browser or OS shortcuts may intercept the keys. There is no web shake detector or global desktop shortcut.

## 5. Reports and submission

A `FeedbackReport` contains `id`, `invokedAt`, `trigger` (`code` or `shortcut`), trimmed `message`, app and SDK identity, device diagnostics, copied context and an optional screenshot. App version/build are included when configured.

The screenshot is `{ blob, mimeType: 'image/png', width, height, byteSize }`. A `Blob` holds binary image data; it is not base64 and `JSON.stringify` does not turn it into an image upload. Built-in delivery handles the Blob, or your callback can append it to your own `FormData` request and await that work.

Submit requires nonempty text. While awaiting submission, editing, Submit and Remove are disabled; Close remains available. Successful completion dismisses the form. Failure preserves the draft, image and report ID and permits a manual retry. No persistent queue or automatic retry is added.

### Use built-in delivery

Obtain a compatible API's base URL, project ID, form ID and publishable key separately. Replace only the `createFeedback` configuration above with:

```ts
const feedback = createFeedback({
  appId: 'com.example.app',
  delivery: {
    baseUrl: 'https://your-api.example.com',
    projectId: 'your-project-uuid',
    formId: 'your-form-uuid',
    publishableKey: 'your-publishable-project-key',
  },
});
```

Replace all four delivery values; keep the existing button and cleanup code. Supply exactly one of `delivery` or `onSubmit`. The SDK handles image upload and report delivery and waits for acceptance before dismissing. Browser cookies are omitted from delivery requests. Optional `delivery.timeoutMs` defaults to **30,000 milliseconds per request**. Screenshots larger than **8 MiB** produce an error allowing the user to remove the image and retry the same report.

### Use a custom callback

An `async onSubmit(report, { signal })` must return a Promise. Resolve after your work succeeds; throw or reject to retain the draft for retry. The SDK shows a generic failure rather than exposing your error's private details. Custom callbacks have no SDK-imposed submission timeout.

Close aborts the supplied `AbortSignal`, a cancellation notification. Your callback must observe it and pass it to cancellable work, such as your own `fetch`. Cancellation cannot retract completed work or stop a Promise that ignores the signal. Late results cannot reopen or modify a dismissed form.

## 6. Cleanup and framework integration

`feedback.close()` discards the current draft. A later opening gets a new report ID. `feedback.destroy()` also releases listeners, UI and owned resources; it is safe to repeat and is terminal. Create a new client to use feedback afterward.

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

The renderer may load the page's existing images or fonts while drawing. Those asset requests are separate from feedback delivery, which starts only after Submit.

Diagnostics are synchronous snapshots at opening, copied for retries. Optional unsupported, invalid or throwing readings stay absent; collection adds no permission requests, listeners, network probes or dependencies.

| Information | Report fields and meaning |
| --- | --- |
| Browser and layout | `userAgent`, `language`, `online`; `viewport` width/height, scale and aspect-ratio orientation. `online` is a hint, not proof of internet access. |
| Hardware/input hints | `hardwareConcurrency`, `deviceMemoryGiB`, `maxTouchPoints`, `pointer` (`fine`, `coarse`, `none`), `hover`. RAM is a coarse reported bucket, not free memory; concurrency is not CPU load. |
| Screen/visible area | `screenWidth`, `screenHeight`, `screenAvailableWidth`, `screenAvailableHeight`, `colorDepth`; optional `visualViewport` width/height/scale/offsetLeft/offsetTop. Dimensions are CSS pixels; PNG dimensions are image pixels, with capture scale capped at 2. |
| Preferences | `appearance` (`light`, `dark`), `reducedMotion`, `contrast` (`more`, `less`, `custom`, `no-preference`), `forcedColors`; `layoutDirection` only for an explicit root `ltr`/`rtl` attribute. Browser appearance can differ from your app's selected theme. |
| Security/network hints | `secureContext`, `crossOriginIsolated`; `networkEffectiveType` (`slow-2g`, `2g`, `3g`, `4g`), `networkRttMs`, `networkDownlinkMbps`, `networkSaveData`. These passive network estimates do not identify Wi-Fi or the actual mobile radio. |

Browsers may reduce or withhold these values. The SDK does not collect battery, physical network type, Wi-Fi names, site/disk storage, device uptime, permission inventories, high-entropy client hints, full URLs, timezone, location, clipboard, logs, user-assigned device names or persistent identifiers. It does not profile JavaScript memory or intercept network traffic. User IDs enter only through explicit app context.

The English dialog follows system appearance and provides labelled controls, keyboard navigation and status announcements. Verify font scaling, focus and screen-reader behavior within your app.

## 8. SDK checks and troubleshooting

Run development checks from the SDK folder:

```sh
cd "/path/to/cmdh/sdk/web"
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
| Submit does not upload feedback | The callback above discards reports locally. Configure delivery or implement and await your own callback work. |
