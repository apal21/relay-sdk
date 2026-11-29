# Browser test app

This is a small TypeScript/Vite app for trying the web feedback SDK before adding it to your own project. Vite serves the app in your browser; TypeScript adds type checks to JavaScript. There is no UI framework, backend, analytics, font or image asset dependency.

The only runtime dependency is the SDK archive `../../sdk/web/feedback-sdk-web-0.1.0.tgz`. Setup installs its built contents, not a link to SDK source. Submission callbacks run locally. **Nothing is uploaded, and no endpoint, project key or hosted feedback service is configured.**

## 1. Check the requirements

Use Node.js **24.15 or a newer 24.x release** to build this checkout; npm 12 was used for verification. Node runs the Terminal tools, and npm installs their packages. Visitors only need a browser to run a built app.

In Terminal, from any folder:

```sh
node --version
npm --version
```

The commands below use `/path/to/relay-sdk` as a placeholder for this repository's folder. Replace it with your actual path before running each command. Keep the quotes if your path contains spaces.

## 2. Set up the app

In Terminal:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm run setup
```

Setup installs missing SDK build dependencies, builds and packs the current SDK, then installs that archive and this app's development tools. A package archive is the `.tgz` file npm can install locally. Nothing is published to a registry. Wait for setup to finish before starting the app.

## 3. Run it in your browser

In Terminal:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm run dev
```

Open [http://127.0.0.1:4174/](http://127.0.0.1:4174/) in your browser. Keep this Terminal running. Press **Ctrl+C** in that Terminal to stop the server. For other commands, open a second Terminal and change to the app folder there.

The server listens locally and requires port 4174. If that port is occupied, it reports an error instead of silently switching to another address.

## 4. Try the feedback flows

1. Leave **Include screenshot** checked and choose **Succeed locally**. Click **Open feedback**. The form has a text area, screenshot preview, Remove, Submit and Close. The green public panel should appear in the capture; the marked private account panel and password control should be excluded. Enter a message and submit. The form waits briefly, then closes with a local success status.
2. Open a new form and press **Remove** before submitting. The host's printed report should have `screenshot: null`. Also try unchecking **Include screenshot** before opening: that form starts without an image. Device details still accompany text-only reports.
3. Choose **Fail once per report, then succeed** and open feedback. The first Submit shows a local failure and retains the draft. Press Submit again without closing: the report ID stays the same, the printed attempt becomes 2, and the callback succeeds.
4. Choose **Wait until Close cancels**, open feedback and submit. The form remains pending with Close available. Press **Close**. The host status confirms that its callback observed cancellation. There is no submission timeout.
5. Enable **Ctrl+Shift+Y shortcut**, focus the page outside an input or select, and press **Ctrl+Shift+Y**. The shortcut is off by default and ignores editable fields and repeated key events. Some browser or system shortcuts can intercept it.

The app prints the last callback's feedback, context, device diagnostics and screenshot MIME type, dimensions and byte count. It does not print a Blob, base64 or image bytes. `screenshot: null` is this app's display format for the SDK's absent screenshot field. Device details are printed by this host app, not shown as SDK form fields.

Supported browser diagnostics now include processor/RAM estimates, screen/visual-viewport dimensions, pointer capabilities, appearance preferences and passive network hints. Missing fields are expected: browsers differ and can reduce or withhold readings. These are snapshots, not speed tests, exact free RAM or disk capacity. A failed attempt and retry keep the same opening values even if browser preferences change. See the [field reference](../../sdk/CONTRACT.md#4-device-information-and-units) for meanings and units; no browser permission prompt is added.

The payload panel is marked private so a prior report is excluded from later captures. All supplied account and user values are synthetic test values. Screenshot rendering is an approximation and can omit unsupported content; see the [SDK's capture and privacy limits](../../sdk/web/README.md#7-capture-privacy-and-diagnostics).

Normal success and failure wait locally to exercise pending submission. Pending mode waits for the callback's `AbortSignal`, a notification that the SDK has cancelled the draft. The handler cleans up its timer and abort listener when it settles. It makes no backend request.

## 5. Update the installed SDK after editing it

Stop the development server with Ctrl+C, then run:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm run setup
npm run dev
```

Setup repacks the SDK and refreshes the installed archive and lockfile even when the SDK version has not changed. Editing SDK source alone does not update this app's installed copy. Do not edit the copy inside `node_modules`.

## 6. Check a production build

In a Terminal opened to this app:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm run typecheck
npm run build
```

Typecheck validates the TypeScript. Build also checks types and writes browser-ready files to `dist/`; it does not open a browser or keep a server running. To inspect those built files locally, first stop any development server using port 4174, then run:

```sh
cd "/path/to/relay-sdk/test-apps/web"
npm run preview
```

Open [http://127.0.0.1:4174/](http://127.0.0.1:4174/) again. Preview is a local check of the build, not a deployment. Stop it with Ctrl+C when finished. See [SDK validation](../../sdk/VALIDATION.md) for browser coverage and verification limits; WebKit checks do not certify every Safari device, and Firefox acceptance remains unverified on this host.

## 7. Troubleshoot

| Symptom | What to do |
| --- | --- |
| `node` or `npm` is not found | Install the required Node version and reopen Terminal. |
| `package.json` or the `setup` script is missing | Run `cd "/path/to/relay-sdk/test-apps/web"` first, replacing the placeholder with your actual path. |
| Vite, TypeScript or the SDK cannot be found | Run `npm run setup` from this app folder and wait for it to finish. |
| Port 4174 is already in use | Open the existing server's address, or stop it with Ctrl+C in its Terminal before running another server. Dev and preview use the same port. |
| Terminal does not accept another command | The server is still running. Use a second Terminal or stop it with Ctrl+C. |
| SDK edits do not appear | Stop the server, run setup again, then restart it and reload the browser. |
| A capture is missing or incomplete | Check the screenshot checkbox and private markings. Capture can fail without preventing text feedback. |
| The shortcut does not open the form | Enable its checkbox, focus this page outside editable controls, and check whether the browser or OS intercepts the keys. |
| Submit does not email or upload feedback | Expected here: the callback accepts or rejects locally. Use the [SDK's direct-delivery configuration](../../sdk/web/README.md) in your own app once the backend is deployed. |

For your own integration, follow the [web SDK guide](../../sdk/web/README.md). For the other platform test apps, see the [test-app overview](../README.md).
