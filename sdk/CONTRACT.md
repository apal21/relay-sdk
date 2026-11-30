# Relay API and data reference

This reference defines the version-2 API used by SDK 0.1.0. Use a platform README to install an SDK. The production service is separate and is not deployed by this repository.

## Endpoints and configuration

The base URL defaults to `https://api.feedbackrelay.app` and is configurable. Use HTTPS in production. Team/relay IDs are required at client initialization; `send(data, options)` always uses that fixed destination. Two destinations require separate clients, each with its own context/resources. URL-encode IDs as path components.

```http
GET /v1/sdk/teams/{teamId}/relays/{relayId}
X-Relay-Key: your-publishable-key
```

Every send fetches fresh settings. Return HTTP 200, `Content-Type: application/json`, `Cache-Control: no-store` and:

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

The first three fields are required with the exact types shown. `uploadLimits` is optional; if present it must be a non-null object with all three nonnegative safe integers. Sizes are bytes; any zero limit disables file parts, including empty files. Unknown additional fields are ignored. Responses are limited to 64 KiB. Invalid/missing/unsupported settings stop the send before capture or POST; disabled settings return a disabled error. Failed requests do not reuse a previous configuration response. There is no polling or refresh API.

The limits above are an example backend policy, not SDK quotas. If an otherwise valid enabled GET omits `uploadLimits`, SDK fallback is 10 files, 3,145,728 bytes per file and 3,145,728 bytes combined. Valid backend values can raise or lower these defaults. Present null/partial/malformed values reject configuration, and failed/disabled GETs do not permit a fallback send. Exceeding the effective allowances produces invalid-data. The SDK checks count and known per-file/total sizes after GET, before reading file contents, capture, ticket/upload or finalization. The service must recheck actual received bytes, including plain HTML. Keep advertised allowances within your transport's total request budget.

Use the same URL for final submission. Ordinary data/diagnostics use JSON; form data/files use multipart as described below:

```http
POST /v1/sdk/teams/{teamId}/relays/{relayId}
Content-Type: application/json
X-Relay-Key: your-publishable-key
```

### Request body and Content-Type

| Request | Actual body | Request Content-Type |
| --- | --- | --- |
| SDK string, finite JSON or automatic diagnostic | Version-2 JSON object containing data and metadata | `application/json` |
| SDK FormData / native RelayFormData / browser File or Blob | Original multipart fields/files plus `_relay_metadata` | `multipart/form-data; boundary=...` |
| Screenshot ticket request | JSON descriptor | `application/json` |
| Screenshot binary upload | Ticket fields plus PNG file part | `multipart/form-data; boundary=...`; file part is `image/png` |
| Plain HTML POST with default encoding | URL-encoded named fields | `application/x-www-form-urlencoded` |
| Plain HTML with `enctype`/submit-button `formenctype` set to multipart | Original fields and file parts | `multipart/form-data; boundary=...` |

`send('hello')` preserves `data` as the string `hello` inside a JSON envelope, which uses `application/json`.

Let the SDK/transport generate the matching multipart boundary; do not set that header yourself. Each file part has its own MIME type, such as `text/plain` or `image/png`, which does not replace the request's multipart Content-Type.

For browser use, allow the intended origins through CORS with GET/POST/OPTIONS and the Content-Type/X-Relay-Key headers. Browser requests omit cookies and reject redirects.

## SDK envelope

```json
{
  "schemaVersion": 2,
  "submissionId": "019a0000-0000-7000-8000-000000000001",
  "invokedAt": "2026-11-30T10:00:00.000Z",
  "kind": "data",
  "data": { "message": "The checkout button did not respond", "rating": 3 },
  "app": { "id": "com.example.app", "version": "1.0", "build": "1" },
  "sdk": { "name": "@feedbackrelay/web", "version": "0.1.0", "platform": "web" },
  "device": { "language": "en", "viewport": { "width": 390, "height": 844, "scale": 3, "orientation": "portrait" } },
  "context": { "screen": "Checkout" }
}
```

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Payload format, currently 2 |
| `submissionId` | SDK-generated UUID, or the original UUID explicitly supplied for a retry |
| `invokedAt` | Time this send began, as a UTC ISO 8601 string |
| `kind` | `data` for strict JSON or `diagnostic` for normalized input |
| `data` | Exact accepted JSON, or `{ type, value, truncated }` for diagnostics |
| `app` | App ID and available version/build |
| `sdk` | SDK name, version and integration platform |
| `device` | Available readings from the allowlist below |
| `context` | Explicit strict JSON object copied for this send |
| `screenshot` | Optional PNG descriptor, never image bytes, base64 or a local URI |
| `uploadId` | Added only when finalizing a completed image upload |

The app defines its own fields in `data`. The SDK adds metadata; it does not render or validate a form schema.

After durable acceptance, return:

```json
{
  "receipt": {
    "id": "019a0000-0000-7000-8000-000000000002",
    "submissionId": "019a0000-0000-7000-8000-000000000001",
    "receivedAt": "2026-11-30T10:00:01.000Z"
  }
}
```

SDK methods resolve/call back only after validating a receipt with the matching submission ID. Use the receipt's `id` as the server record ID. App IDs and publishable keys do not establish app authenticity.

## Strict data and context

`send` detects input automatically. Finite JSON (null, booleans, strings, finite numbers, arrays and string-keyed objects) is preserved exactly. JavaScript exact objects are plain data objects/dense arrays. Errors, cycles, dates, collections and custom native objects use bounded diagnostic normalization. Valid JSON that exceeds size/depth/node limits fails; it does not fall back to truncation. FormData/File/Blob and native RelayFormData take the multipart path, not diagnostic normalization.

Swift accepts Any? and typed JSONValue; nil/Optional.none maps to JSON null and Optional.some preserves JSON values. Kotlin Char/CharSequence (including StringBuilder/Android Editable) becomes exact text. Other JSON-compatible values include ordinary primitive numbers, maps/lists/native arrays and JSONObject/JSONArray with string keys. Native arrays, including ByteArray, become JSON arrays unless explicitly appended as attachments. Native objects are inspected only through safe selected/stored fields; private platform internals and ordinary getters are not read. Use explicit dictionaries/maps when exact field selection matters.

`setContext` replaces stored context. `clearContext` empties it. Per-send context replaces stored context for that send, rather than merging. Data and context are snapshotted at the call; later edits do not change in-flight values. Rejected context does not replace valid stored context. Exact data and context are not redacted; normalized diagnostics use the rules below.

| Limit | Maximum |
| --- | --- |
| Strict data | 64 KiB encoded JSON |
| Context | 64 KiB encoded JSON object |
| Strict nesting / values | 32 levels / 10,000 values |
| Diagnostic envelope | 32 KiB |
| Final JSON | 128 KiB |
| Configuration/receipt response | 64 KiB |
| PNG | 8 MiB |
| Active sends per client | 4 |
| Caller multipart parts | 1,000 |
| Multipart field names/text values | 64 KiB |
| Field name / filename / MIME | 128 / 255 / 127 UTF-8 bytes |

Individual limits do not override the final JSON limit. For example, two near-64 KiB values can exceed 128 KiB after metadata is added. Numbers use platform floating-point precision; use strings for exact decimals and identifiers.

## Multipart fields and files

Browser/RN FormData and native RelayFormData preserve original field order, repeated names and binary files. Text parts remain strings; choose JSON when values must retain numeric/boolean types. A top-level browser File/Blob becomes a multipart `file` part; File keeps its name and a Blob uses `blob`. Empty file parts are preserved and count toward limits, including an unselected browser file input's empty part. If the app wants to omit these empty parts, remove them before calling send. Do not place file bytes in JSON/base64. Binary values nested inside a diagnostic object are summaries, not uploaded attachments.

SDK final submission uses `Content-Type: multipart/form-data` with a transport-generated boundary and `X-Relay-Key`. Original parts are followed by one reserved text part named `_relay_metadata`. Its value is the schema-version-2 JSON envelope with `kind: "data"` and **no `data` member**. It contains identity, diagnostics, context and optional screenshot descriptor/uploadId. The service reads text/file content from the actual multipart parts. Never manually set the multipart Content-Type without its boundary.

The SDK rejects caller fields beginning `_relay_`. An enhanced HTML form must remove its hidden `_relay_key` before passing FormData to the SDK. Plain HTML instead uses that field to authenticate scope. Treat filenames as metadata, not storage paths. Field names are limited to 128 UTF-8 bytes, filenames to 255 and MIME types to 127; CR, LF and NUL are invalid. Native multipart text, names and local paths must be valid Unicode; malformed text returns invalid-data instead of changing during encoding. JSON preserves escaped code units. The SDK does not open a file picker.

React Native 0.86 transport URL-encodes the entire filename, including percent signs. When `sdk.platform` is `react-native`, the service must decode a filename once; preserve browser, plain-HTML and standalone native filenames without this decoding. RN field names reject control characters, quotes and backslashes because its installed transport does not escape them; the installed RN transport handles the upload.

Keep host-owned files readable and unchanged until the send finishes or is canceled. Retrying also requires the original files to remain available. SDK cleanup does not delete caller-owned files. Browser File/Blob data is immutable; form entries are snapshotted before network work. Screenshot capture is separate and still uses its own ticket/upload flow before multipart finalization.

The service sets `uploadLimits` and enforces actual count/per-file/total sizes plus its raw request limit. SDK structural guards (1,000 caller parts and 64 KiB field names/text values) protect device/transport resources; they are separate from backend file allowances. Raising an allowance does not raise an API gateway/Lambda request budget. Larger attachments may require a direct-upload protocol and backend design; do not silently truncate or normalize file bytes.

## Diagnostics and arbitrary objects

`send` automatically recognizes errors and other non-JSON diagnostic objects. No option or converter is required. The JSON wire envelope then has `kind: "diagnostic"` and data shaped as:

```json
{
  "type": "object",
  "value": { "screen": "Checkout", "self": { "$ref": "#" } },
  "truncated": false
}
```

Repeated/circular identities become `$ref` paths rooted at `#`; path segments escape `~` as `~0` and `/` as `~1`. Special values use `$type` markers, for example date, number, bytes, redacted, accessor and unavailable. Collections use arrays where needed. Treat markers as diagnostic data, never executable values.

| Platform | Available input details |
| --- | --- |
| Web / React Native | Own enumerable string-keyed data, arrays, dates, maps/sets, bigint and binary length. Errors include available name/message/stack/cause/code, aggregate errors and own data. |
| Kotlin | Scalars, collections, JSON values, dates, enums, app-defined stored fields (including private) and public inherited fields. Throwable includes type/message, up to 50 frames, cause and suppressed exceptions. Getters/private platform internals are skipped; static/transient/synthetic/delegate fields are omitted. R8 may rename/strip fields; use maps for stable names. |
| Swift | Scalars, collections, dictionaries and stored fields. NSError includes domain/code/description/userInfo/underlying errors. No original throw-site stack is available. Computed properties/custom mirrors are skipped; use a dictionary for precise fields. |

Limits: 8 levels, 500 nodes, 50 entries per container, 8 KiB strings, 32 KiB envelope and a soft 25 ms inspection budget. `truncated` indicates omitted/bounded data. Binary bytes are not embedded.

Common credential keys are redacted. Secrets inside strings, stacks, screenshots or unrecognized fields are not detected. Normalizers avoid ordinary getters and custom serialization where possible, but proxies, iterators, error formatters and native implementations can still execute host code. Such work cannot always be interrupted. Prefer small selected objects; keep application error recovery separate from failure to send a diagnostic.

## Screenshots and upload

Capture is enabled only if backend, client and per-send settings permit it. A global/backend prohibition cannot be overridden by an individual send. Capture follows successful configuration, has a five-second waiting budget and is best effort. Missing host, protected content, capture failure or deadline permits data-only submission. Late capture results are discarded.

Native capture requires the explicitly supplied UIWindow/Activity; React Native selects its active host internally. Native images are not redacted. Android honors FLAG_SECURE, uses PixelCopy on API 26+, and ordinary View rendering on API 24–25. Hardware surfaces can be missing. UIKit/browser drawing cannot guarantee CPU preemption when canceled.

Web lazily loads its DOM renderer. It excludes password fields, `data-relay-private`, configured private selectors and all iframe content, including exclusions found in open shadow roots. Private slots omit their owning shadow component. It does not change the live page or request screen sharing. CSS/cross-origin/video/canvas limitations remain; existing page assets may be fetched during rendering.

For a PNG, first request a ticket:

```http
POST /v1/sdk/teams/{teamId}/relays/{relayId}/uploads
Content-Type: application/json
X-Relay-Key: your-publishable-key
```

```json
{
  "submissionId": "019a0000-0000-7000-8000-000000000001",
  "screenshot": { "mimeType": "image/png", "width": 390, "height": 844, "byteSize": 100000 }
}
```

Return either `{ "receipt": { ... } }` for already accepted work, or a ticket:

```json
{
  "uploadId": "issued-upload-id",
  "url": "https://your-private-upload-host.example.com/",
  "fields": { "key": "issued-object-key", "policy": "issued-policy" },
  "expiresAt": "2026-11-30T10:02:00.000Z"
}
```

The SDK sends ticket fields plus a binary PNG `file` in multipart form data to `url`, without `X-Relay-Key`. It then finalizes at the relay URL using JSON or multipart metadata with the PNG descriptor and `uploadId`. No base64, arbitrary screenshot URL or caller bucket is accepted as report metadata. Temporary RN files stay internal until upload/finalization completes or cancellation cleans them up.

Upload failure fails the send; it does not silently remove a selected capture. An oversized image returns `screenshot-too-large`. The host can offer an explicit retry with capture disabled and the same submission ID. The app owns file selection, previews and retry input; the SDK keeps no persistent queue.

## Retry, cancellation and server responsibilities

The host owns retry input. Retries use the same client/relay; replacing a client or switching destinations must clear retry state. Let the SDK create a new UUID for new work; reuse the error's submission ID only for a retry of that occurrence. A retry fetches settings again and snapshots current diagnostics/capture. The first server-accepted payload must remain immutable.

The service must atomically deduplicate `(teamId, submissionId)`, return the original receipt for repeated acceptance and reject ID reuse under another relay. A canceled/timed-out request might already be accepted. Client cancellation cannot retract it. `destroy` cancels owned work and prevents future sends; a fifth active send fails as busy. There is no automatic retry or offline queue.

Client error codes are `invalid-data`, `invalid-options`, `configuration`, `disabled`, `busy`, `cancelled`, `destroyed`, `delivery` and `screenshot-too-large`. Show useful feedback in your UI. A receipt is the acceptance signal; the original application error and a reporting error are separate concerns.

Production needs tenant-scoped authorization, key validation/revocation, rate/storage limits, upload tickets bound to the submission, PNG verification, private storage and cleanup. Recheck settings/key validity during acceptance. A publishable key cannot prevent forged/spam requests. These protections belong in the service; the local fixture is not production infrastructure.

## Plain HTML submission

The plain-HTML service contract accepts `application/x-www-form-urlencoded` or `multipart/form-data` with files at the same relay POST URL. The reserved `_relay_key` field supplies the publishable key and is removed from submitted data. Other `_relay_` names are reserved. Ordinary repeated text names remain repeatable values; text stays strings and file parts stay binary. The service must enforce its attachment policy for HTML too.

No JavaScript, SDK installation or script tag is needed. A deployed compatible service must implement this route; this repository does not deploy the production backend. There is no SDK envelope, device diagnostic collection or screenshot; the service wraps accepted fields as a data submission and generates its ID. Return the same JSON receipt/error format, not redirects or hosted success pages. The browser displays JSON after native navigation. Without a caller-supplied SDK submission ID, resubmitting a native HTML form is a new occurrence.

## Device information and units

Diagnostics are copied for each send. The iOS network snapshot uses a short-lived probe. A manual retry takes fresh readings. Without a native window/Activity, window-specific values are omitted. The SDK adds no polling, speed tests, file scans, profiling, permission requests or dependencies for diagnostics.

All device fields below are optional. Unsupported APIs, unavailable services, invalid values and failed optional reads omit the affected fields. A reported `false` or meaningful zero is different from a missing reading. OS/browser hints do not establish identity, actual CPU load or endpoint reachability.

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

Native SDKs also collect these readings. React Native inherits the same fields for its underlying OS; it adds no second collector.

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

Keep the iOS privacy manifest and Android normal networking permissions. Diagnostic snapshots need no runtime permission prompt, additional entitlement or required-reason API declaration. Host privacy disclosures must describe the data actually sent. A service that validates device keys must allow these optional fields.
