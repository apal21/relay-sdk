# Feedback SDKs

The four SDKs use one backend trigger per client. Its type chooses the action: `form` opens a text area, optional screenshot preview with Remove, Submit and Close; `event` sends supplied data without UI. Both reports include app identity, diagnostics and explicitly supplied context. There are no dynamic fields, media pickers, automatic error interception or persistent queues.

## 1. Choose a submission mode

- **Built-in delivery:** provide a compatible service URL, project ID, trigger ID and publishable key. The SDK loads backend behavior and handles report/screenshot submission.
- **Custom handler:** your app receives a report and completes asynchronously. Add `remoteConfiguration` with the same service values to keep behavior managed by the backend, or omit it for explicit backend-free local mode.

Configure exactly one mode. Neither mode requires an administrator login in the SDK. Built-in delivery needs a deployed service and issued identifiers; no service or account is created automatically.

## 2. Choose a platform

| SDK | Implementation | Requirement | Integration guide |
| --- | --- | --- | --- |
| iOS | Swift package; UIKit sheet and SwiftUI helper | iOS 15+, Swift 5.9+ | [iOS](ios/README.md) |
| Android | Kotlin library; Android platform Views | Android API 24+, JDK 17 | [Android](android/README.md) |
| React Native | TypeScript API over the native SDKs | RN 0.86.3, New Architecture; iOS 15.1+ / Android API 24+ | [React Native](react-native/README.md) |
| Web | Framework-neutral TypeScript/ESM package | Modern browser | [Web](web/README.md) |

React Native supports native app builds, including Expo native builds. Expo Go cannot load the native module. Browser applications use the separate web SDK.

## 3. Install in your app

Follow your platform's complete integration guide. Packages are unpublished: Swift and Kotlin use source dependencies; JavaScript packages are built and installed from a local `.tgz`, a compressed npm package.

A platform guide includes its required installation steps, working initialization/opening code, optional settings, report handling and cleanup. The shared contract is additional reference, not a prerequisite for opening the form.

## 4. Initialize once

Keep the client alive between calls. Create the native/web client or await React Native initialization, choose one submission mode, then connect your app's action to `invoke(data)`. Each client has exactly one trigger ID; an invocation cannot change it.

Form triggers need a live presentation host: a UIKit controller, Android Activity, React Native's foreground native host or the current browser document. Native event triggers can run without a window/Activity and omit its screenshot and window-specific diagnostics. Release the client when the integration's owner is permanently retired.

Connected clients fetch `GET /v1/sdk/projects/{projectId}/triggers/{triggerId}` using `X-Feedback-Key`. Reports use **POST to that exact URL**. `invoke` waits for initial settings; React Native initialization already awaits them. The form-only `open` convenience still needs native configuration readiness. No capture or automatic trigger runs before valid settings arrive.

## 5. Understand opening and submission

A **draft** is the open form in memory. A **report** is submitted data. An **attempt** is one submission to the host handler or service.

Opening copies context and diagnostic readings, records the time/trigger, and attempts capture before adding SDK UI. Capture failure still permits text feedback. Another opening while a draft is active reuses it and does not replace its options. An opening result confirms presentation, not report acceptance.

Submit requires nonblank trimmed text. While awaiting submission, editing, Submit and screenshot removal are disabled; Close remains available.

- Success dismisses and releases the draft.
- Failure preserves the draft and report ID for retry.
- Close discards the draft and signals cancellation. Late results cannot change a closed or newer form.

Custom handlers have no SDK-imposed timeout and must cooperate with cancellation. Built-in delivery has network timeouts. Closing cannot undo work already accepted by a server.

For an event trigger, `invoke(data)` captures permitted details and awaits submission without opening a form. For a form trigger, it attaches the supplied data to the draft and returns after presentation; the user still must press Submit. Results distinguish `presented`, `alreadyOpen` and `submitted`. `open()` remains a form-only convenience.

Strings, errors and other supplied values become a bounded JSON-safe `data` object. Circular/shared references use `$ref` markers; special values use `$type` markers. Common credential keys are redacted, and large values are truncated. This is a diagnostic snapshot, not a lossless object serializer. See the [payload rules](CONTRACT.md#11-supplied-data-and-errors) for limits and platform differences.

Only one invocation is active per client. Event submission failure exposes its report ID through `FeedbackInvocationError` (Kotlin: `FeedbackInvocationException`). A deliberate retry can pass that UUID in invocation options. Keep the original input if you need to retry; the SDK adds no event queue or automatic retry.

## 6. Configure optional behavior

| Setting | Default | Behavior |
| --- | --- | --- |
| Capture | Backend setting | Applies to form and event triggers. A host privacy prohibition also wins over per-invocation settings and removes an active image. |
| Mobile shake | Backend setting | iOS needs explicit motion forwarding; Android tracks a foreground Activity. |
| Web shortcut | Backend setting | Runs only in the focused document outside editable controls. |
| Context | Empty | JSON values deliberately supplied by the host, copied for each opening. |

Per-invocation context replaces configured context rather than merging. Changes affect future invocations only. On logout, close active work containing the previous user's context, then clear context. Re-enabling capture does not restore a discarded screenshot. Automatic shake/shortcut runs only for form triggers, has a two-second cooldown and does not open duplicate forms.

`refreshConfiguration` applies backend changes and shares concurrent fetches. Settings stay in memory, with no polling or persistent cache; changes are not pushed instantly. Initial failures leave feedback unavailable. Failed refreshes preserve the last valid settings. Disabling or changing the trigger type cancels active work. Local mode uses the fixed form, capture-on/automatic-trigger-off defaults and existing local setters.

## 7. Handle data and cleanup

Reports contain `type` (`form` or `event`), a stable ID, invocation time/method, message, app/SDK information, available diagnostics, context, optional normalized `data` and an optional PNG. Event messages are empty; form messages must contain trimmed text. `trigger` still means `code`, `shake` or `shortcut`; the configured `triggerId` identifies the backend route.

| Platform | Image value |
| --- | --- |
| Swift | `report.screenshot?.data`: `Data` |
| Kotlin | `report.screenshot?.data`: `ByteArray` |
| React Native | `report.screenshot?.uri`: private temporary file URI |
| Web | `report.screenshot?.blob`: `Blob` |

Metadata serialization excludes binary image bytes. Consume an RN image before its handler resolves, rejects or is canceled; a retry supplies a new URI. Kotlin handlers must read/copy image bytes before completing the attempt.

`close()` discards a draft or cancels the current event submission. Swift/Kotlin/web `destroy()` permanently retires that client. React Native `shutdown()` releases its integration and permits a later awaited `initialize()`. Process termination loses in-memory work.

## 8. Capture and diagnostics

Capture is app-only and best effort. Android honors secure windows. Web reconstructs the visible DOM; unsupported CSS, cross-origin media and separate rendering surfaces can be missing. It excludes passwords, marked private elements, SDK UI and iframe content without changing the live page. Native capture does not automatically detect personal information; disable it on sensitive screens.

Diagnostics use small opening-time snapshots, not background polling. Supported readings include OS/model, viewport/language, native battery/power/thermal state, memory capacity, display/layout settings and passive network hints. Missing optional values remain absent. The [field reference](CONTRACT.md#4-device-information-and-units) lists exact names, units and platform differences.

Disk space, device uptime, permission/assistive-technology inventories, identifiers, location, Wi-Fi names, clipboard, intercepted requests and logs are excluded. No new permissions, entitlements, required-reason declarations or libraries were added for diagnostics. The host remains responsible for its screenshots, custom context and accurate privacy disclosures. App IDs and diagnostics are not proof of app authenticity.

## 9. SDK development and verification

Development commands belong to the source checkout; installed JavaScript archives contain runtime files and declarations, not the contributor toolchain. Each platform guide provides its own checks. [VALIDATION.md](VALIDATION.md) records completed SDK checks, measurements and remaining limits.

Swift uses system frameworks; Android uses platform APIs and Kotlin's standard library; React Native adds no npm runtime dependency beyond its peers. Web bundles `html2canvas` and loads it only when capture is requested. Required privacy resources, strings and third-party notices remain; no fonts, icon packs, stock images or analytics clients are bundled.

## 10. Configure direct delivery

Each platform guide includes its exact initializer. All use four separate values:

| Value | Meaning |
| --- | --- |
| `baseUrl` | Service HTTPS base URL, without the `/v1/sdk/...` route |
| `projectId` | Project ID issued by the service |
| `triggerId` | Trigger ID belonging to that project; its backend type selects form or event behavior |
| `publishableKey` | Active submission-only project key |

Publishable keys are visible in distributed apps and cannot prove an authentic installation. Do not include administrator tokens or server credentials.

Text/data-only submission uses one POST to the trigger URL. With a screenshot, the SDK obtains a ticket at that URL's `/uploads` child, uploads PNG bytes and POSTs metadata to the trigger URL before completing submission. Form failure preserves the selected image; an event failure returns its report ID for an explicit retry. Images over the default 8 MiB limit produce an actionable error. A compatible service deduplicates by project/report ID and returns the original receipt for accepted retries.

Licensing remains `UNLICENSED`, and no package has been published to a registry.
