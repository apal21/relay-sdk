# Report and behavior reference

This is the shared contract for SDK version **0.1.0**. Read a [platform integration guide](README.md#2-choose-a-platform) first if you are installing the SDK. This reference explains the data and lifecycle rules in one place; method names differ by platform.

Choose either a custom submission handler or built-in delivery to a compatible feedback API. They are mutually exclusive. Direct delivery requires a deployed service and an issued project ID, trigger ID and publishable key. Each client has one trigger ID. Server implementation is outside this repository.

## 1. Terms

| Term | Meaning |
| --- | --- |
| Client | The SDK object, or the React Native singleton, kept alive by the host app. |
| Host app | The app or webpage using the SDK. |
| Trigger | Backend configuration selecting a `form` or `event` action for a client. |
| Context | Extra JSON values the host deliberately supplies, such as a screen name. |
| Draft | The feedback currently open in memory. |
| Report | The form or event data given to the submission handler. |
| Attempt | One submission. Retrying a failed form creates another attempt. |
| Submission handler | The function the SDK calls to accept or deliver a report. |
| Metadata | The report's descriptive fields, excluding binary image bytes. |

## 2. Report fields

This TypeScript-like shape shows the common fields, not a constructor to paste into an app. Use the SDK's own exported types in code.

```ts
interface FeedbackReport {
  type: 'form' | 'event';
  id: string;
  invokedAt: string;
  trigger: 'code' | 'shake' | 'shortcut';
  message: string;
  app: { id: string; version?: string; build?: string };
  sdk: {
    name: string;
    version: '0.1.0';
    platform: 'ios' | 'android' | 'web' | 'react-native';
  };
  device: Record<string, unknown>;
  context: Record<string, JSONValue>;
  data?: { type: string; value: JSONValue; truncated: boolean };
  screenshot?: { mimeType: 'image/png'; width: number; height: number; byteSize: number };
}

type JSONValue =
  | string | number | boolean | null
  | JSONValue[]
  | { [key: string]: JSONValue };
```

The screenshot above shows its common descriptor. The actual report also supplies the platform-specific binary value or URI listed below.

| Field | Meaning |
| --- | --- |
| `type` | `form` for user-submitted feedback or `event` for a submission without UI. |
| `id` | A UUID created at invocation. Form retries retain it; an event retry can explicitly reuse it through invocation options. |
| `invokedAt` | Invocation time as a UTC ISO 8601 string. Form retries retain it; a new explicit event invocation gets a new timestamp. |
| `trigger` | Invocation method: `code`, mobile `shake` or web `shortcut`. This is separate from the backend's `triggerId`. Events use `code`. |
| `message` | Trimmed, nonempty user feedback for a form; an empty string for an event. Supplied errors/objects belong in `data`. |
| `app` | App identity, version and build where available. Native defaults come from the app bundle/package; web requires an explicit app ID. |
| `sdk` | Implementation name, SDK version and integration platform. Names can differ between native implementations; React Native sets `platform` to `react-native`. |
| `device` | The available readings from the allowlist below. Missing values are omitted. |
| `context` | The host's custom JSON values copied for this opening. These cannot replace top-level SDK fields. |
| `data` | Optional normalized input from `invoke(data)`; see the supplied-data rules below. `open()` and automatic openings do not attach input. |
| `screenshot` | Optional PNG descriptor and platform image value. Absent when disabled, removed, protected, timed out or unavailable. |

App IDs, user-supplied context and report IDs are metadata, not authentication credentials. The SDK does not verify app ownership or the truth of a user's feedback.

## 3. Screenshot values and lifetime

| SDK | Image field | Important handling rule |
| --- | --- | --- |
| Swift | `screenshot.data: Data` | Native PNG bytes. `metadataJSONData()` excludes these bytes. |
| Kotlin | `screenshot.data: ByteArray` | Read/copy during submission. The getter makes a copy; SDK-owned buffers are cleared during cleanup. `toJson()` excludes bytes. |
| React Native | `screenshot.uri: string` | Private temporary file URI. Read/copy before that handler settles or is canceled. |
| Web | `screenshot.blob: Blob` | Browser PNG bytes. Built-in delivery uploads them; a custom handler must handle binary upload separately from JSON. |

The SDK does not bridge screenshots as base64. Swift and Kotlin metadata serialization includes the image's MIME type, dimensions and byte size, never its bytes. JavaScript reports have an image value that must be handled separately from ordinary JSON in custom-handler mode; built-in delivery handles this separation.

**React Native files belong to an attempt, not the whole draft.** Success, rejection, cancellation or runtime teardown can delete the attempt's PNG. Failure may leave the form and native in-memory image open; retry then creates a new URI. Stop reading when the callback's `AbortSignal` is aborted. Do not persist a URI and expect the file to exist later.

Close/removal releases SDK-owned image data or references. It cannot delete copies already retained by host code or retract an upload already started by the host.

## 4. Device information and units

Synchronous snapshots are taken at invocation, before SDK UI is added. The iOS network snapshot uses the existing short-lived probe. Form submission and retry reuse the opening's readings; a new explicit event invocation takes a new snapshot. Without a native window/Activity, window-specific values are omitted. The SDK adds no polling, speed tests, file scans, profiling, permission requests or dependencies for diagnostics.

All additional diagnostic fields below are optional. Unsupported APIs, unavailable services, invalid values and failed optional reads omit the affected fields. A reported `false` or meaningful zero is different from a missing reading. OS/browser hints do not establish identity, actual CPU load or endpoint reachability.

| Key | Native | Web |
| --- | --- | --- |
| `osName`, `osVersion` | OS name and version | Omitted |
| `model`, `manufacturer` | Generic device model/manufacturer, not a user-assigned name | Omitted |
| `viewport` | Host size, scale and orientation | Page viewport size, pixel ratio and orientation |
| `language` | App/system language where available | Browser language |
| `batteryLevel` | Available fraction from 0 to 1 | Omitted |
| `batteryState` | `charging`, `full`, `unplugged` or `unknown`, where available | Omitted |
| `networkType` | `wifi`, `cellular`, `ethernet`, `none` or `other`, where available | Omitted |
| `userAgent` | Omitted | Browser-provided user agent |
| `online` | Omitted | Browser-provided boolean hint |

`viewport` contains `width`, `height`, `scale` and `orientation` (`portrait` or `landscape`). Width and height are **points on iOS**, **dp on Android** and **CSS pixels on web**. Scale is screen density or the browser's device pixel ratio.

The native SDKs also include these inexpensive snapshots. React Native inherits the same fields for its underlying OS; it adds no second collector.

| Key | Available on | Meaning and unit |
| --- | --- | --- |
| `memoryTotalBytes` | iOS, Android | Physical RAM on iOS; kernel-accessible RAM on Android. Bytes, not marketed capacity. |
| `memoryAvailableAppBytes` | iOS | Advisory remaining allocation headroom for this app. Not unused device RAM or app usage. |
| `memoryAvailableSystemBytes` | Android | Estimated available system RAM, including reclaimable memory. Bytes; not guaranteed app allocation capacity. |
| `memoryLow` | Android | Whether Android currently reports low system memory. |
| `processorCount` | iOS, Android | Active processors on iOS; processors available to the Android runtime. Not CPU utilization. |
| `lowPowerMode` | iOS, Android | Low Power Mode / battery-saver state. |
| `thermalState` | iOS, Android API 29+ | iOS: `nominal`, `fair`, `serious`, `critical`. Android: `none`, `light`, `moderate`, `severe`, `critical`, `emergency`, `shutdown`. OS severity categories, not temperature. |
| `appearance` | iOS, Android | Effective host appearance: `light` or `dark`. |
| `layoutDirection` | iOS, Android | Host layout direction: `ltr` or `rtl`. |
| `contentSizeCategory` | iOS | UIKit's raw Dynamic Type category identifier. |
| `fontScale` | Android | Configured text scale. Informational; modern font scaling can be nonlinear. |
| `locale` | iOS | Current Foundation locale identifier, such as `en_US`. Not physical location. |
| `osApiLevel` | Android | Android SDK/API level. |
| `displayWidthPixels`, `displayHeightPixels` | iOS, Android | Host display's native/mode dimensions in pixels, separate from the content viewport. |
| `displayMaxFramesPerSecond` | iOS | Maximum display frame-rate capability, not measured app FPS. |
| `displayRefreshRateHz` | Android | Reported display refresh rate in Hz, not measured app FPS. |
| `safeAreaInsets` | iOS, Android | Object with `top`, `right`, `bottom`, `left`. Points on iOS, dp on Android. Android includes system bars/cutouts, not keyboard insets. |
| `isInMultiWindowMode`, `isInPictureInPictureMode` | Android | Host Activity's reported window modes. |
| `networkExpensive` | iOS | Whether the reported path is considered expensive. |
| `networkConstrained` | iOS | Whether the path is constrained by Low Data Mode. |
| `networkSupportsIPv4`, `networkSupportsIPv6`, `networkSupportsDNS` | iOS | Reported path capabilities. These do not expose addresses or DNS servers. |
| `networkMetered` | Android | Whether Android considers the active network metered. |
| `networkValidated` | Android | Android's network-validation hint; not a guarantee that a particular API works. |
| `dataSaverEnabled` | Android | Data Saver is enabled, including when this app is exempt. Does not by itself mean the app's traffic is restricted. |

Do not subtract iOS app headroom from total RAM to calculate memory use. Do not compare it directly to Android's available-system-memory estimate. Simulator/emulator values may describe their host or configured environment rather than a physical phone. Device memory and thermal readings can change immediately after the snapshot.

Web adds only synchronous, browser-exposed readings. Each is optional and may be reduced or withheld by browser privacy settings.

| Key | Meaning and unit |
| --- | --- |
| `hardwareConcurrency` | Browser-reported logical concurrency. May be lower than the device's actual processor count. |
| `deviceMemoryGiB` | Coarse RAM bucket in GiB where supported. Not available memory; no fixed upper bound is assumed by the SDK. |
| `maxTouchPoints` | Reported maximum simultaneous touch contacts. Zero is a valid value. |
| `screenWidth`, `screenHeight` | Current screen dimensions in CSS pixels, not guaranteed physical panel resolution. |
| `screenAvailableWidth`, `screenAvailableHeight` | Browser-reported available screen area in CSS pixels. |
| `colorDepth` | Browser-reported screen color depth in bits. |
| `visualViewport` | Positive `width`, `height`, `scale`; optional finite `offsetLeft`, `offsetTop`. Dimensions/offsets are CSS pixels; scale is the visual viewport's zoom scale. |
| `appearance` | Exposed `light`/`dark` preference, which can differ from the app's actual theme. |
| `reducedMotion` | Recognized reduced-motion preference. |
| `contrast` | Recognized `more`, `less`, `custom` or `no-preference` contrast preference. |
| `forcedColors` | Whether the browser reports active forced colors. |
| `pointer` | Primary pointer capability: `fine`, `coarse` or `none`. |
| `hover` | Whether the primary input can hover. |
| `layoutDirection` | Explicit root-document `dir` of `ltr` or `rtl`, when supplied. Not a scan of component styles. |
| `secureContext`, `crossOriginIsolated` | Browser-provided context flags, when exposed. |
| `networkEffectiveType` | Estimated quality class: `slow-2g`, `2g`, `3g` or `4g`. Not the physical transport or radio generation. |
| `networkRttMs` | Browser-reported estimated round-trip time in milliseconds. |
| `networkDownlinkMbps` | Browser-reported estimated downlink rate in megabits/second. |
| `networkSaveData` | Browser-reported reduced-data preference. |

There is no battery request, storage estimate, high-entropy client-hint request or performance observer. Network estimates reuse exposed values; they do not run requests. Native and web `appearance`/`layoutDirection` have the platform-specific meanings above.

Screenshot width and height are **PNG pixels**. They are not guaranteed to equal viewport size multiplied by scale: iOS limits the longest image edge to 1440 pixels and encoded output to 8 MiB; Android limits the longest edge to 1600 pixels; web limits its rendering scale to 2.

The SDK omits disk space, device uptime/boot time, keyboard inventories, permission inventories, assistive-technology inventories, user-assigned device names, persistent identifiers, location, timezone, Wi-Fi names, IP addresses, clipboard, intercepted requests and logs. Web also omits battery, physical network type, full page URL and site-storage usage. No combined device fingerprint is created. A host may add identifying values through context, but must decide how to handle and disclose that data.

The existing iOS privacy manifest and Android permissions are unchanged. These additions need no new runtime permission, entitlement or required-reason API declaration. This is not an app-review exemption: host privacy disclosures must still accurately describe collected report data. A service with a strict device-field allowlist must accept the documented optional fields before clients using these additions submit to it.

## 5. Context rules

Context is copied for each opening. Later mutations to a caller-owned object or configured context do not change an open draft. A per-opening context replaces the configured context completely; there is no merge. Repeated `open` calls while a draft is active do not apply new options.

Use finite JSON values: strings, ordinary numbers, booleans, null, arrays/lists and objects/maps with string keys. Do not pass functions, dates as native objects, undefined values or circular structures. Convert a date to a string first.

| SDK | Additional rules |
| --- | --- |
| Swift | Uses typed `JSONValue` values and checks them with `JSONEncoder`; non-finite numbers fail validation. No matching explicit 32-level/64 KiB cap is defined by this SDK. |
| Kotlin | Objects use string-keyed maps; arrays use lists. Numbers must be `Byte`, `Short`, `Int`, `Long`, `Float` or `Double`, and finite. Custom number classes are rejected. Nesting beyond 32 levels is rejected. |
| React Native | Plain JSON objects/arrays only. Nesting beyond 20 levels and serialized UTF-8 context beyond 64 KiB are rejected. |
| Web | Plain JSON objects/arrays only. Nesting beyond 32 levels is rejected. There is no matching 64 KiB cap in the current implementation. |

Changing or clearing context affects future openings only. On logout or account change, close an open draft before clearing user-related context; otherwise that draft still contains the earlier snapshot.

## 6. Opening and capture

1. Configure one client with built-in delivery or a custom submission handler.
2. Call `invoke(data)`. It snapshots supplied data/context and waits for initial backend settings. Local mode uses the fixed form without a configuration request.
3. For `form`, capture before showing SDK UI, attach data to the draft and return a presentation result. The user must still enter text and press Submit.
4. For `event`, capture only when the backend permits it, submit without UI and return only after the handler/service accepts the report.
5. Capture failure permits a report without an image. Only one invocation may run per client. An existing form returns `alreadyOpen` and keeps its original data.

Results are `presented`, `alreadyOpen` or `submitted`; only `submitted` includes a report ID and confirms acceptance. `open()` remains a form-only convenience and rejects/unavailable-results for event triggers. Swift/Kotlin `open` needs configuration loaded first; asynchronous `invoke` waits for it. Native event calls may omit a presenter/Activity and then omit their screenshot. Web invocation still needs a browser document; imports remain safe during server rendering.

Capture has a five-second waiting budget. Synchronous UIKit drawing cannot be interrupted mid-call; iOS discards results completed after the deadline. Browser DOM rendering also has no true CPU cancellation. Late results are ignored and owned resources are released when work can finish.

Swift form opening returns when presentation starts; it is not an animation-completion or submission receipt. Other SDKs use their documented callback/Promise presentation results. Native forms need a valid foreground host; React Native iOS form presentation currently requires one foreground key window. An unavailable form host produces an error/result instead of silently choosing another app window.

Connected capture follows backend settings. Host/global disabling also wins over per-opening options, discards pending image results and removes the active image. Enabling at the host cannot override the backend or restore a discarded image. Only backend-free local mode defaults to capture enabled.

Capture is app-only and best effort. Android honors `FLAG_SECURE`, including a secure flag added before asynchronous capture delivery. On API 26+, Android uses `PixelCopy`; API 24–25 draws normal Views and may miss separate hardware surfaces. Native SDKs do not automatically mask personal information.

Web reconstructs the visible viewport and never requests screen sharing. Before cloning, it excludes passwords, `data-feedback-private` elements, configured private selectors and SDK UI, including inside open shadow roots. A private slot excludes its owning shadow component. All iframe content is omitted. Exclusion can affect the image layout but does not modify the live page. Unsupported CSS and cross-origin/video/canvas content can be missing or inaccurate; rendering may fetch the page's existing assets.

## 7. Submission, retry and cancellation

For custom-handler delivery, completion works as follows:

| SDK | Success | Failure | Cancellation signal |
| --- | --- | --- | --- |
| Swift | Return from `async throws` handler | Throw an error | Task cancellation |
| Kotlin | `completion.success()` | `completion.failure(message)` | `completion.onCancel { ... }` |
| React Native / web | Resolve/return from an `async` handler | Throw/reject | Second argument's `AbortSignal` |

JavaScript handlers must return a Promise. A handler may ignore the second argument for an immediate local example, but real pending work must observe it to stop cooperatively. Do not report success before the delivery operation has completed. HTTP helpers can return a response for a failed status; check that status too.

While submitting, the SDK disables editing, Submit and Remove screenshot. Close remains available. Blank text and repeated Submit actions do not start another attempt. There is no arbitrary custom-handler timeout. Built-in delivery has configurable network timeouts and follows the same draft and cancellation rules.

- Success dismisses the form and releases the draft.
- Failure preserves text, the remaining screenshot and the report ID, and allows retry.
- Close discards the draft and signals cancellation. Late/duplicate results cannot change a closed or newer form.

A retry may use edited text or omit a removed image while retaining the draft's ID and opening data. A delivery service should deduplicate successfully accepted reports and define how it handles changed bytes for an already-accepted ID. A failed attempt must not be confused with successful acceptance.

For events, `invoke` awaits the same submission handler/transport without UI. On delivery failure, `FeedbackInvocationError` (Kotlin `FeedbackInvocationException`) exposes `reportID`/`reportId`. Pass it back in invocation options for an explicit retry; preserve your original input if needed. The client does not retain a failed event draft or retry automatically. Validation, disabled-trigger and cancellation errors are separate from delivery failures. An explicit retry creates a new snapshot/time, so the service must return the first immutable accepted receipt for a reused report ID.

Drafts are in memory only. Form uploads start after Submit; event uploads start during explicit `invoke`. There is no background queue or recovery after process death. Close cancels the current form or event cooperatively. Cancellation cannot retract a request already accepted by a server.

## 8. Triggers and client cleanup

Automatic shake/shortcut is enabled only for a `form` trigger after valid backend configuration permits it. Local mode defaults to automatic triggers disabled. These gestures run only in the foreground, have a two-second cooldown and are suppressed while a draft or event invocation is active. They never send events automatically.

- iOS shake needs explicit UIKit motion-event forwarding. The helpers do not swizzle methods, replace windows at runtime or take first-responder ownership.
- Android registers its accelerometer listener only for a foreground host, and stops it during feedback, backgrounding or destruction.
- Web shortcuts need an explicit key combination. They ignore editable controls, repeated keys and text composition, and only operate in the focused, visible document. Reserved browser/OS shortcuts may not reach the SDK.

`close()` discards the current draft or cancels an event but leaves the client available. Swift/Kotlin/web `destroy()` permanently ends that client instance; create another before reuse. React Native `shutdown()` releases its client/listeners and allows a later awaited `initialize()`. Native bridge invalidation during a React Native runtime reload releases that bridge's pending work.

## 9. React Native bridge and package layout

The `FeedbackSDK` native module uses React Native's **New Architecture**. **Codegen** is React Native's build tool for generating bindings from the TypeScript native-module specification. These are build requirements, not extra UI libraries.

The bridge exchanges typed events containing report JSON and an optional file URI. Each submission, including a UI-free event, creates a fresh attempt ID; JavaScript runs the handler and acknowledges success/failure. A report ID identifies the report across retries; an attempt ID identifies one pending callback. Cancellation invalidates that attempt. Stale acknowledgements are ignored, and listeners are installed before initialization/triggers. JavaScript normalizes input before crossing the bridge; native code reuses that JSON snapshot.

Swift and Kotlin source in `sdk/ios` and `sdk/android` is the source of truth. Packing React Native copies the required native source, resources and manifest into its generated `native/` directory. A packed package works without sibling repository folders. Do not edit generated copies or install another standalone copy of the same native core alongside the React Native package.

Web is an ESM package: it uses JavaScript `import`/`export` and ships TypeScript declarations. It has its own independent UI and capture implementation. Development fixtures and build dependencies are excluded from shipped SDK runtime artifacts.

## 10. Backend runtime configuration

Built-in delivery automatically uses its service values for configuration. With a custom callback, the optional `remoteConfiguration` uses the same service fields. Do not also supply `delivery`. Without either service option, the SDK runs in explicit local mode.

```http
GET /v1/sdk/projects/{projectId}/triggers/{triggerId}
X-Feedback-Key: your-publishable-project-key
```

Return HTTP 200 with `Content-Type: application/json`, `Cache-Control: no-store` and JSON:

```json
{
  "schemaVersion": 1,
  "type": "form",
  "enabled": true,
  "screenshotEnabled": true,
  "shakeEnabled": true,
  "shortcut": { "key": "h", "meta": true, "alt": true }
}
```

- `schemaVersion` must be 1 and `type` must be `form` or `event`. The three booleans are required, actual JSON booleans; responses are limited to 16 KiB. Missing, invalid or unsupported settings do not enable a fresh client.
- `enabled` gates all invocations. Refreshing to false or changing `type` cancels active work.
- `screenshotEnabled` permits capture for this trigger, including error/event submission. The host's global/per-invocation privacy restriction and Android protected-content restrictions still win. Refreshing to false removes the active image; refreshing to true never recaptures an existing draft.
- `shakeEnabled` applies only to native form triggers. Existing UIKit motion forwarding remains necessary. Connected `setShakeEnabled(false)` suppresses shake locally; true only restores the backend choice. Local initializer shake preferences cannot enable a backend-disabled trigger.
- `shortcut` applies to web. Omit it or return null to disable it. Otherwise supply a nonblank `key` and at least one of `meta`, `ctrl` or `alt`; modifiers are booleans. `shift` is optional. Native clients ignore this web-only field. Connected web clients reject manual `setShortcut` changes.
- `event` ignores both shake and shortcut settings. Unknown additional properties are ignored. This response does not define dynamic fields; `form` still renders the fixed text area and optional screenshot.

Initialization starts a fetch automatically. `invoke` waits for initial settings. Swift/Kotlin `open` is unavailable while loading; use `refreshConfiguration` before that form-only method. React Native `initialize` awaits native configuration, and web `open` awaits the initial request. Refresh calls share an in-flight request. Fetches use existing transport timeouts and reject redirects. No account token is added; web omits browser credentials and the Swift session disables cookies/credential storage.

Valid settings stay in memory until explicit refresh, destruction or process termination. There is no polling, disk cache or push connection. A failed refresh preserves the previous valid settings. An initial failure can be retried through refresh, or reinitialization after a rejected React Native initialization. Closing while web initialization is pending cannot cause late presentation; destruction/runtime invalidation cancels owned configuration requests and rejects stale results.

The service validates the project/trigger/key and returns only publishable settings. The key identifies submission scope, not app authenticity. Browsers need CORS for GET, POST, OPTIONS, `Content-Type` and `X-Feedback-Key`. Initialization/GET never uploads report data. Submission starts after form Submit or explicit event invocation.

### Submission at the same URL

POST report metadata to the **exact GET URL**, with `Content-Type: application/json` and `X-Feedback-Key`. There is no `/configuration` or `/events` suffix. A report without an image needs one POST. For an image, first POST `{ reportId, screenshot: { mimeType, width, height, byteSize } }` to that URL's `/uploads` child. The service returns either `{ alreadyAccepted: true, receipt }` or `{ uploadId, url, fields, expiresAt }`. The SDK uploads a multipart PNG to the returned `url` using `fields`, without the API key, then POSTs report metadata plus `uploadId` to the trigger URL. Never put binary bytes or a temporary URI in metadata JSON.

Acceptance returns `{ receipt: { eventId, reportId, receivedAt } }` with the matching report ID. The service must validate trigger ownership/type, deduplicate project/report IDs and reject reuse under another trigger. Publishable keys cannot prevent fabricated requests; server authorization, quotas and upload validation remain essential.

This replaces the earlier `formId` routes. Update configuration and submission together; no compatibility alias is included in this unpublished SDK.

## 11. Supplied data and errors

Call `invoke(data)` with a string, error or another value. The SDK snapshots only that supplied value, not app memory or global state. The report adds:

```json
{
  "data": {
    "type": "object",
    "value": { "message": "Checkout failed", "self": { "$ref": "#" } },
    "truncated": false
  }
}
```

`type` describes the input (`string`, `error`, `object`, etc.). `value` is safe JSON. Repeated/circular object identities become `$ref` paths into `value`, starting at `#`; path segments escape `~` as `~0` and `/` as `~1`. Special values use `$type` objects, such as `date`, `number`, `bytes`, `redacted`, `accessor` or `unavailable`. Sets and non-string-key maps use `values` arrays. These markers are diagnostic data; do not evaluate or automatically reconstruct them as live objects.

| Platform | What can be preserved |
| --- | --- |
| Web / React Native | Own enumerable properties with string keys, arrays, native maps/sets/dates, special numbers, bigint and binary byte length. Errors add name, message, available stack, cause, aggregate errors, code and own extra data. |
| Kotlin | Scalars, maps, iterables, arrays, JSONObject/JSONArray, dates, enums and public instance fields. Throwable adds type, message, up to 50 stack frames, cause and suppressed exceptions. Private fields and Kotlin property getters are not inspected; pass a map for chosen details. |
| Swift | Scalars, Swift arrays/sets/dictionaries and stored fields exposed by standard reflection. NSError adds type, domain, code, description and userInfo (including underlying errors). Arbitrary Objective-C collections and custom mirrors receive a type summary. Swift errors do not carry an original throw-site stack automatically. |

Binary values add their byte length, not contents. Functions and unsupported/unreadable objects receive summaries. Ordinary property getters, `toJSON`, custom `toString` and custom Swift mirrors are not invoked. Reading an error's native stack/description or a supplied custom iterator can still execute host/runtime code; proxies and native error implementations cannot be made side-effect-free by the SDK. Prefer a small map/plain object when you need exact control.

Traversal stops at 8 nested levels, 500 visited nodes or 50 entries per container, with strings limited to 8 KiB of UTF-8. It checks a best-effort 25 ms traversal budget and caps the encoded envelope at 32 KiB. A single host getter, iterator, error formatter or synchronous runtime operation cannot be preempted. Oversized/omitted content sets `truncated: true`; summaries and reference/redaction markers alone do not indicate size truncation. The snapshot is intentionally incomplete rather than an unbounded serializer.

Common password, secret, token, authorization, cookie and API/private-key field names are redacted. This does not discover secrets inside messages, stacks, screenshots or arbitrary strings. Pass only data appropriate to send, and configure event screenshots explicitly in the backend; event submission has no preview or user Submit step. Context remains a separate strict-JSON field and does not use this normalizer.
