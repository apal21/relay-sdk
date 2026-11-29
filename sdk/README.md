# Feedback SDKs

The four SDKs open the same fixed form: a text area, an optional screenshot preview with Remove, Submit and Close. Reports include app identity, device diagnostics and explicitly supplied context. There are no dynamic fields, media pickers or persistent queues.

## 1. Choose a submission mode

- **Custom handler:** your app receives a report and completes asynchronously. The handler can accept locally or use your existing delivery system.
- **Built-in delivery:** provide a compatible service URL, project ID, form ID and publishable key. The SDK handles report and screenshot submission.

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

Keep the client alive between button taps. Create the native/web client or await React Native initialization, choose one submission mode, then connect your app's action to `open`.

Swift and Android callers provide a live presentation host. React Native uses its foreground native host; web opens in the current document. Release the client when the integration's owner is permanently retired.

## 5. Understand opening and submission

A **draft** is the open form in memory. A **report** is its submission data. An **attempt** is one press of Submit.

Opening copies context and diagnostic readings, records the time/trigger, and attempts capture before adding SDK UI. Capture failure still permits text feedback. Another opening while a draft is active reuses it and does not replace its options. An opening result confirms presentation, not report acceptance.

Submit requires nonblank trimmed text. While awaiting submission, editing, Submit and screenshot removal are disabled; Close remains available.

- Success dismisses and releases the draft.
- Failure preserves the draft and report ID for retry.
- Close discards the draft and signals cancellation. Late results cannot change a closed or newer form.

Custom handlers have no SDK-imposed timeout and must cooperate with cancellation. Built-in delivery has network timeouts. Closing cannot undo work already accepted by a server.

## 6. Configure optional behavior

| Setting | Default | Behavior |
| --- | --- | --- |
| Capture | Enabled | Global disabling wins over per-opening settings and removes an active image. |
| Mobile shake | Disabled | iOS needs explicit motion forwarding; Android tracks a foreground Activity. |
| Web shortcut | Disabled | Requires an explicit combination; runs in the focused document outside editable controls. |
| Context | Empty | JSON values deliberately supplied by the host, copied for each opening. |

Per-opening context replaces configured context rather than merging. Changes affect future openings only. On logout, close any draft containing the previous user's context, then clear context. Re-enabling capture does not restore a discarded screenshot. Automatic triggers have a two-second cooldown and do not open duplicate forms.

## 7. Handle data and cleanup

Reports contain a stable ID, invocation time/trigger, trimmed message, app/SDK information, available diagnostics, context and an optional PNG.

| Platform | Image value |
| --- | --- |
| Swift | `report.screenshot?.data`: `Data` |
| Kotlin | `report.screenshot?.data`: `ByteArray` |
| React Native | `report.screenshot?.uri`: private temporary file URI |
| Web | `report.screenshot?.blob`: `Blob` |

Metadata serialization excludes binary image bytes. Consume an RN image before its handler resolves, rejects or is canceled; a retry supplies a new URI. Kotlin handlers must read/copy image bytes before completing the attempt.

`close()` discards one draft. Swift/Kotlin/web `destroy()` permanently retires that client. React Native `shutdown()` releases its integration and permits a later awaited `initialize()`. Process termination loses in-memory drafts.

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
| `formId` | Feedback-form ID belonging to that project |
| `publishableKey` | Active submission-only project key |

Publishable keys are visible in distributed apps and cannot prove an authentic installation. Do not include administrator tokens or server credentials.

Text-only feedback uses one API request. With a screenshot, the SDK obtains a temporary upload ticket, uploads PNG bytes and finalizes the event before completing submission. Failure preserves the selected image. Images over the default 8 MiB limit produce a removable-image error. Retries retain their report ID; a compatible service returns the original receipt for an already accepted report.

Licensing remains `UNLICENSED`, and no package has been published to a registry.
