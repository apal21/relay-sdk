# Feedback SDKs

The four SDKs provide the same feedback form: a text box, an optional screenshot preview with **Remove screenshot**, **Submit** and **Close**. App and device information accompanies the report; it is not displayed as extra form fields.

## 1. Understand the current version

Choose one submission mode when creating the client:

- **Local/custom handler:** your app supplies `onSubmit`, a function called when the user presses Submit. The SDK waits for it to finish. The supplied test apps use this mode and need no AWS setup or backend.
- **Direct delivery:** supply the backend URL, project ID, form ID and publishable key. The SDK sends feedback to this project's API and screenshots to its private S3 storage. Developers integrating the SDK do not need their own backend.

Do not configure both modes. Direct delivery requires a compatible deployed service and an issued project ID, form ID and publishable key. The server is maintained separately; use a local callback to test without one.

## 2. Choose a platform

| SDK | Implementation | App requirement | Integration guide |
| --- | --- | --- | --- |
| iOS | Swift package, UIKit form, SwiftUI helper | iOS 15+ | [iOS](ios/README.md) |
| Android | Kotlin library and Android platform Views | Android 7 / API 24+ | [Android](android/README.md) |
| React Native | JavaScript API over the same native implementations | RN 0.86.3, New Architecture; iOS 15.1+ / Android API 24+ | [React Native](react-native/README.md) |
| Web | TypeScript and browser-native UI | Modern browser APIs; see tested browsers in the guide | [Web](web/README.md) |

React Native supports native builds, including Expo native builds. **Expo Go cannot load this SDK.** The web SDK is separate and does not require React.

## 3. Try a local app

Start with the [test-app guide](../test-apps/README.md). The apps live beside `sdk/`, outside the libraries. One Expo project covers both React Native mobile targets.

Test in this order:

1. Open feedback with the app's button.
2. Enter a message. Submit becomes available when the trimmed text is nonempty.
3. Inspect or remove the screenshot.
4. Submit in local success mode. The form closes and the host app displays the report.
5. Choose fail-once mode. The first attempt stays open with an error; retry succeeds with the same report ID.
6. Choose wait-for-cancellation mode. Submit, then Close. The handler receives cancellation.
7. Enable mobile shake or the configured web shortcut and try that opening path.

These apps are the recommended starting point. Smaller examples also remain inside the SDK folders for development and SDK tests.

## 4. Install and initialize in your app

Use your platform guide for exact commands and complete code. These packages are local and unpublished. JavaScript packages are built and packed into a `.tgz` file, a compressed npm package, before an app installs them.

The common flow is:

1. Install or link the SDK.
2. Create a client, or initialize the React Native client once.
3. Choose a local submission handler or direct-delivery configuration. Start with the guide's local handler if you are trying the UI before deploying the backend.
4. Connect a button to the opening method.
5. Add optional context, screenshot settings and triggers.
6. Release the client when its owner no longer needs it.

Keep the client alive between button taps. Creating a new client on each tap can leave extra listeners or make cleanup harder.

## 5. Understand opening and submission

A **draft** is the feedback currently open in memory. A **report** is the data passed to your handler. A **submission attempt** is one press of Submit; a failed draft can have several attempts.

When opening, the SDK copies the current context, records the time and trigger, collects device information and attempts to capture the app before adding its own form. If capture fails, is disabled or exceeds its waiting budget, the text-only form still opens.

Opening is separate from submission. Swift returns a result when presentation starts; Android, React Native and web have their own callback or Promise results. None means that a report has been delivered. Repeated opening requests reuse the active draft and do not apply new per-opening options to it.

On Submit, surrounding whitespace is removed. While the handler is pending, the text box, Submit and Remove screenshot are disabled; Close stays available.

- **Success:** the form closes and the SDK releases its draft.
- **Failure:** text, the remaining image and the report ID stay available for retry.
- **Close:** the draft is discarded and the handler is told to cancel. Late results cannot update a newer form.

Custom handlers have no SDK-imposed submission timeout. They must finish or cooperate with cancellation. Built-in delivery has configurable network timeouts. Close cannot undo an upload or request already accepted by a server. A failed network attempt keeps the draft for a manual retry; there is no persistent queue.

## 6. Set optional behavior

| Setting | Default | Behavior |
| --- | --- | --- |
| Screenshot capture | Enabled | Can be disabled globally or for one opening. Global disabling wins. |
| Mobile shake | Disabled | iOS needs explicit event forwarding; Android listens while the host Activity is foregrounded. |
| Web shortcut | Disabled | Needs an explicit key combination; works in a focused page outside editable fields. |
| Custom context | Empty | App-supplied JSON values copied for each opening. |

**Context** means extra values you deliberately provide, such as a screen name or your own user ID. A per-opening context replaces the configured context; it does not merge. Changing or clearing context affects future openings, not the open draft. At logout, close any open draft and then clear user-related context. Type and size limits differ by platform; see the [shared reference](CONTRACT.md).

Disabling screenshots also removes an active preview and discards a pending capture result. Enabling capture again does not restore that image; open a new draft to capture again. Removing an image affects future attempts, not data already given to your handler.

Automatic triggers have a two-second cooldown and do not open another form while a draft is active. The browser or operating system may reserve a keyboard shortcut before the SDK sees it.

## 7. Handle the report and clean up

Reports include an ID, opening time, trigger, trimmed message, app/SDK information, available device information, custom context and an optional PNG screenshot.

| Platform | Image supplied to your handler |
| --- | --- |
| Swift | `report.screenshot?.data`, a `Data` value |
| Kotlin | `report.screenshot?.data`, a `ByteArray` |
| React Native | `report.screenshot?.uri`, a private temporary file URI |
| Web | `report.screenshot?.blob`, a browser `Blob` |

Image dimensions are PNG pixels. Viewport dimensions use iOS points, Android dp or browser CSS pixels; they need not match the image's dimensions.

**React Native:** read or copy the image while that submission handler is running. Its file can be deleted when the handler resolves, rejects or is canceled, even if the form stays open after failure. A retry supplies a new URI. Do not save the URI for later use.

Use `close()` to discard just the current draft. Final cleanup differs:

| SDK | Cleanup | Reuse afterward |
| --- | --- | --- |
| Swift | `destroy()` | Create a new client. |
| Kotlin | `destroy()` | Create a new client. |
| Web | `destroy()` | Create a new client. |
| React Native | `await shutdown()` | You may call and await `initialize()` again. |

Drafts stay in memory. There is no saved draft history or persistent delivery queue; ending the app process loses the draft.

## 8. Understand capture and privacy

Capture is app-only and best effort. It may miss protected content, video or separate rendering surfaces. Android skips `FLAG_SECURE` windows. Web reconstructs the visible page from its DOM, the browser's page structure; this is an approximation, not screen sharing.

Web capture omits passwords, marked private elements, SDK UI and iframe content. A private slot in an open shadow component excludes that component. Filtering does not change the live page. The web guide explains custom selectors and rendering limits. Native SDKs do not automatically discover personal information in screenshots; disable capture on sensitive screens.

Native diagnostics include available OS/app versions, generic model, viewport, battery state and coarse network type. Web includes viewport, browser-provided user agent/language and an online hint; it omits battery and network type. Missing readings are absent. The SDK does not collect user-assigned device names, persistent device identifiers, location, Wi-Fi names, clipboard, logs or intercepted requests.

App IDs identify an application but do not authenticate a request. Context, screenshots and user-written feedback can contain personal information; the host app owns their handling and disclosures. The iOS package includes a privacy manifest describing SDK data access for Apple tooling.

## 9. Build and verify

Each platform guide contains build and test commands. [VALIDATION.md](VALIDATION.md) records what was actually tested, measured final-app impact and remaining limits. Tests, examples, documentation and build tools are separate from runtime SDK code.

- iOS uses system frameworks.
- Android uses platform APIs and Kotlin's standard library.
- React Native adds no npm runtime dependency beyond React/React Native peers.
- Web bundles `html2canvas` and loads it when screenshot capture is requested.

Required privacy resources, native strings and third-party notices are retained. There are no bundled fonts, icon packs, stock images, analytics clients or unused UI frameworks. These packages have not been published by this project and are currently marked unlicensed.

## 10. Configure direct delivery

Use the platform guide for its exact initializer. The same four values apply everywhere:

| Value | What to provide |
| --- | --- |
| `baseUrl` | The service's HTTPS base URL, without a `/v1/sdk/...` route |
| `projectId` | The UUIDv7 ID returned when an Admin creates the project |
| `formId` | The UUIDv7 ID of a feedback form in that project |
| `publishableKey` | An active submission-only key created for that project |

These values are separate configuration fields, not a combined config URL. There is no default organization, project or form. Do not put Cognito access tokens, database credentials or AWS signing credentials into SDK configuration.

The publishable key is visible in a distributed app. It grants intake access only; it cannot read feedback or manage resources. Server-side limits, upload restrictions and validation limit abuse. The key and app ID cannot prove that a request came from a genuine installation.

Text-only feedback uses one API request. With an image, the SDK obtains a short-lived upload ticket, sends binary PNG data directly to S3, then finalizes the report. The image remains selected if delivery fails. For an image larger than the service's 8 MiB default, the form explains that the user can remove it and retry. Successful retries use the original report ID and do not create duplicate accepted events.

Direct delivery does not add an AWS or third-party HTTP library to any SDK. The custom-handler mode remains available for local demos and integrations that choose their own delivery system.
