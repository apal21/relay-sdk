# Feedback SDK for the web

## 1. What you can build now

`@feedback-sdk/web` opens a fixed feedback dialog with a text area, an optional removable screenshot, Submit and Close. Device details accompany the report without adding fields to the form. It works without React or another UI framework.

Choose a custom asynchronous `onSubmit` callback or built-in delivery to a compatible feedback API. The working example below accepts feedback locally and logs metadata; it uploads nothing. Built-in delivery uses fetch and FormData, a publishable project key and private S3 uploads; it requires a deployed service with issued project and form IDs. Server implementation is outside this repository.

This package has not been published to npm. Install a locally built package archive as described below. The SDK has no external runtime npm dependencies; its bundled `html2canvas` screenshot renderer loads only when capture is requested. Build tools, tests and examples do not ship in the package. See [validation and size measurements](../VALIDATION.md) for the measured artifacts and remaining verification limits.

## 2. Check the requirements

To build this checkout, use **Node.js 24.15 or a newer 24.x release**. The checkout was tested with npm 12. Node runs the tools in Terminal; npm installs their packages. The package's lower `engines` value does not describe every development tool's requirements.

Run these commands in Terminal from any folder to check your installation:

```sh
node --version
npm --version
```

You also need a browser. Your own app needs an npm project with a `package.json` and a frontend build tool, such as Vite. A build tool converts TypeScript and package imports into JavaScript the browser can load. Node is a build requirement, not a requirement for visitors running your page.

The commands below use `/path/to/cmdh` as a placeholder for this checkout's folder. Replace it with your actual path before running each command. Keep the quotes if your path contains spaces. If you do not have a web app yet, start with the included test app.

## 3. Try the included test app

In Terminal:

```sh
cd "/path/to/cmdh/test-apps/web"
npm run setup
npm run dev
```

Setup builds and packs the SDK, then installs that package and the test app's tools. Open [http://127.0.0.1:4174/](http://127.0.0.1:4174/) in your browser. The Terminal must remain running while you use the app; press **Ctrl+C** there to stop the server. Use a second Terminal for other commands.

The app demonstrates success, failure with retry, cancellation, screenshot exclusion and an optional shortcut without a backend. Follow its [step-by-step guide](../../test-apps/web/README.md).

## 4. Install the SDK in your own app

First create the package archive from the SDK folder:

```sh
cd "/path/to/cmdh/sdk/web"
npm ci
npm pack
```

`npm ci` installs the exact development dependencies recorded in the lockfile. `npm pack` builds the SDK and creates `feedback-sdk-web-0.1.0.tgz`, an archive containing the installable package. It does not publish the SDK.

Next install that archive in your app. Replace `/absolute/path/to/your-web-app` with the folder containing **your app's** `package.json` before running this block:

```sh
APP_PATH="/absolute/path/to/your-web-app"
cd "$APP_PATH"
npm install "/path/to/cmdh/sdk/web/feedback-sdk-web-0.1.0.tgz"
```

This installs built package files rather than linking your app to SDK source. After SDK changes, run `npm pack` in the SDK folder and the explicit `npm install ...tgz` command in your app again, even if the version number has not changed. Restart your app's development server afterward.

## 5. Initialize a working local callback

Here is a complete small entry point for a TypeScript app using Vite's default file layout. If your app already has a page and entry file, add the button and initialization there instead. Do not open the HTML through `file://`; run your app's frontend development server so it can resolve the package import.

Create `index.html` in your app's root folder:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Feedback example</title>
  </head>
  <body>
    <button id="open-feedback" type="button">Send feedback</button>
    <p id="feedback-status" role="status"></p>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

Create `src/main.ts` in the same app:

```ts
import { createFeedback } from '@feedback-sdk/web';

// The module script runs after the HTML above has been parsed.
const button = document.querySelector<HTMLButtonElement>('#open-feedback');
const status = document.querySelector<HTMLParagraphElement>('#feedback-status');
if (!button || !status) throw new Error('Feedback controls are missing.');

const feedback = createFeedback({
  appId: 'com.example.app',
  onSubmit: async (report, { signal }) => {
    if (signal.aborted) throw signal.reason;
    const { screenshot, ...metadata } = report;
    console.info('Feedback accepted locally', {
      ...metadata,
      screenshot: screenshot ? {
        mimeType: screenshot.mimeType,
        width: screenshot.width,
        height: screenshot.height,
        bytes: screenshot.blob.size,
      } : null,
    });
    status.textContent = 'Accepted locally. Nothing was uploaded.';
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

Run your app's existing development command from its folder. For an app whose `package.json` defines a Vite `dev` script, that is:

```sh
APP_PATH="/absolute/path/to/your-web-app"
cd "$APP_PATH"
npm run dev
```

Open the address printed by your app's server, press **Send feedback**, enter a message and submit. The callback logs the report in the browser's developer console and completes immediately, so the dialog closes. `appId` is a label included in the report; it is not a credential or proof that a request came from your app.

## 6. Open the form from your code

### Optional: send directly to the service

After deploying the backend and explicitly creating a project, form and publishable key, replace the earlier `createFeedback` configuration with:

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

Replace the four delivery values. Keep the existing Open button and cleanup code. Supply `delivery` instead of `onSubmit`; configuring both is rejected. The SDK omits browser credentials on delivery requests and sends the project key to the API only, never S3. See [the shared delivery guide](../README.md#10-configure-direct-delivery).

### Open feedback

Call `feedback.open()` from any browser event where your app should offer feedback. It returns a Promise that resolves after the form is presented, **not after the user submits**. Capture is requested before the SDK UI appears. Repeated calls while opening or editing reuse the current draft.

Text must be nonempty after trimming. During submission, text editing, Submit and Remove are disabled to prevent duplicate attempts; Close remains available. No automatic trigger is enabled by default.

## 7. Add only the optional settings you need

Screenshots are **on by default**. To start without them, add `screenshot: false` to the `createFeedback` options. You can also control later openings:

```ts
feedback.setScreenshotEnabled(false);
```

Global disabling wins over an individual opening's `screenshot: true`. Calling `setScreenshotEnabled(false)` also drops an active preview or pending capture. Call `setScreenshotEnabled(true)` when you want to allow capture again. It does not restore a discarded image; a new draft can capture again.

To omit capture for one new draft, replace the opening call in your existing async event handler with:

```ts
await feedback.open({ screenshot: false });
```

Optional initialization settings include `appVersion`, `appBuild`, `context`, `privateSelectors` and `shortcut`. Context is extra data explicitly supplied by your app:

```ts
feedback.setContext({ screen: 'checkout', userId: 'your-app-user-id' });
```

To supply context for one new draft, use this opening call in your existing async event handler. It replaces the configured context for that draft:

```ts
await feedback.open({ context: { screen: 'help' } });
```

Context accepts finite JSON values: strings, numbers, booleans, null, arrays and plain objects, nested up to 32 levels. It is copied when a draft opens. Later mutations or context changes do not change that draft. Opening options are ignored if a draft is already active. Clearing context affects future drafts. On logout, discard an existing draft before clearing context if it must no longer contain the previous account's data:

```ts
feedback.close();
feedback.clearContext();
```

To enable a keyboard shortcut, choose an explicit combination:

```ts
feedback.setShortcut({ key: 'y', ctrl: true, shift: true });
```

Call `feedback.setShortcut(null)` to disable it later. The shortcut works only in the focused, visible document. It ignores editable fields, repeated key events and input-method composition, and does not open a second form. Automatic openings have a two-second cooldown. Browser or operating-system shortcuts may intercept a combination before the page receives it. This is not a global desktop shortcut; the web SDK does not detect shake gestures.

## 8. Handle reports, retries and cleanup

The exported `FeedbackReport` type follows the [shared contract](../CONTRACT.md). Each report contains:

- A report `id`, invocation timestamp `invokedAt` and `trigger` (`code` or `shortcut`).
- The trimmed `message`, configured app identity/version and SDK identity/version.
- Device diagnostics and the custom context copied for this opening.
- An optional `screenshot` with `blob`, `mimeType: 'image/png'`, `width`, `height` and `byteSize`.

A `Blob` holds binary image data. It is not base64 and will not turn into an image payload through `JSON.stringify`. The local example prints its byte count only. Built-in delivery handles the Blob. If you write a custom upload handler, append it to your own request, for example with `FormData`, and await that work inside `onSubmit`.

Callback behavior determines what the user sees:

- **Resolve or return successfully:** close the form and release the draft.
- **Throw or reject:** show an error and retain the draft, image and report ID for retry.
- **Close during submission:** discard the draft and abort the supplied `signal`. A later opening gets a new ID.

`AbortSignal` is a cancellation notification. Your host callback must observe it and pass it to cancellable work, such as your own `fetch`, to stop that work. The SDK cannot retract an upload or stop a Promise that ignores cancellation. Late callback results cannot reopen or modify a dismissed form. Custom callbacks have no SDK-imposed submission timeout. Built-in delivery uses `delivery.timeoutMs`, defaulting to 30,000 milliseconds per request. There is no persistent queue.

`feedback.close()` discards the current draft. `feedback.destroy()` also removes listeners and UI and releases owned resources. Destroy is safe to call repeatedly and is terminal; create a new client to use feedback again.

Imports are safe during server rendering, where code runs without a browser DOM. Create/use the browser UI after the page is mounted. In React, create the client in a client-side effect, keep it in a ref, and return `() => feedback.destroy()` from that effect. React is not an SDK dependency. In other apps, destroy the client when the page or component that owns it is permanently removed. The example's `pagehide` handler keeps it alive when the browser temporarily caches the page for Back/Forward navigation.

## 9. Understand capture and device details

Capture uses `html2canvas` to approximate the **visible viewport** from the page's DOM, the browser's representation of HTML elements. It is not an operating-system screenshot and never invokes screen sharing. Unsupported CSS, cross-origin assets, video and canvas content may be missing or inaccurate. All iframe content is omitted. Changes to the page during rendering can affect the result. There is no asset proxy or media picker.

The capture wait budget is five seconds. Failure or timeout still permits text-only feedback. The renderer cannot truly cancel synchronous CPU work; the budget does not guarantee it can interrupt a busy browser thread. Closed drafts ignore late results and release owned capture resources when work settles.

Before cloning the page, the SDK excludes password controls, its own UI and elements marked `data-feedback-private`, including in open shadow roots. Shadow roots are component-owned DOM subtrees. A private `<slot>` excludes its owning shadow component because the renderer expands assigned content before filtering that slot. All iframe content is excluded because nested documents cannot be filtered reliably.

```html
<div data-feedback-private>Exclude this subtree from capture.</div>
```

You can also supply existing CSS selectors at initialization, for example `privateSelectors: ['.account-balance', '#private-details']`. These exclusions apply only to capture; they do not hide or rewrite content in the live page. Exclusions can change the captured layout. This is explicit filtering, not automatic detection of personal information. Mark sensitive content or disable screenshots. Removing the preview excludes both its descriptor and image bytes from subsequent attempts. Images are kept in memory only for the active draft.

The renderer may load the page's existing images or fonts to draw them. Those asset requests are distinct from report delivery. Built-in delivery submits only after Submit; the local callback example sends no report.

Web diagnostics include browser-provided user agent, language and online hint where available, plus viewport width/height in CSS pixels, pixel ratio and orientation. The PNG dimensions are image pixels, with capture scale capped at 2. `online` is only a hint, not proof of internet access. Diagnostics are collected for the opening event and are payload-only.

The SDK does not collect battery level, network type, Wi-Fi names, full URL, timezone, location, clipboard contents, logs, user-assigned device names or persistent device identifiers. It does not intercept network traffic. User IDs and other custom values enter only through context explicitly supplied by your app.

The dialog follows system appearance and uses English strings, accessible control labels, keyboard navigation and status announcements. It returns focus to the previous control when that control is still present. Verify it with your app's font scaling and screen-reader setup.

## 10. Verify and troubleshoot

For SDK development checks, run from the SDK folder:

```sh
cd "/path/to/cmdh/sdk/web"
npm ci
npm run typecheck
npm test
npm run test:package
```

`test:package` builds the package and checks isolated package imports, including server-rendering imports. Browser checks use Playwright, a development-only browser automation tool. To install its browsers and run them:

```sh
cd "/path/to/cmdh/sdk/web"
npx playwright install
npm run test:browser
```

See [validation](../VALIDATION.md) for what ran and what remains unverified. Chromium and WebKit were exercised locally. Firefox acceptance could not run on this host because its runtime failed before loading the app. WebKit automation does not certify every Safari release or device.

For the SDK's separate internal development fixture:

```sh
cd "/path/to/cmdh/sdk/web"
npm run dev
```

Open [http://localhost:4173/example/](http://localhost:4173/example/) if Vite reports port 4173; use the printed address if that port was occupied. This fixture is separate from the standalone test app at port **4174**.

| Symptom | What to check |
| --- | --- |
| `node` or `npm` is not found | Install the required Node version, then reopen Terminal. |
| `package.json` or a script is missing | Run the command from the folder shown above; SDK and app folders have different scripts. |
| A tool or `@feedback-sdk/web` cannot be found | Run the appropriate install step. For the test app, run `npm run setup` in `test-apps/web`. |
| The browser cannot resolve the package import | Use the app's frontend server; do not open the HTML with `file://`. |
| Port 4174 is already in use | Use the server already running there, or press Ctrl+C in its Terminal before starting another. |
| SDK changes do not appear | Repack, reinstall the archive explicitly and restart your app's server. |
| The screenshot is absent or incomplete | Capture is best effort; check capture settings, private exclusions and renderer limitations above. Text feedback remains available. |
| Submit does not send an email or reach a server | The current callback owns delivery. The local callback only logs metadata; no backend is connected. |
