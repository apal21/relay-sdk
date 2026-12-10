# Relay API and data reference

This reference defines the version-2 API used by Relay SDKs. Package versions can differ by platform. Use a platform README to install an SDK. The production service is separate and is not deployed by this repository.

## Local configuration and endpoints

The base URL defaults to `https://api.feedbackrelay.app` and is configurable. Use HTTPS in production. Base URLs must not include credentials, a query or a fragment. Team/relay IDs are required at client initialization; `send(data, options)` always uses that fixed destination. Two destinations require separate clients, each with its own context and resources. URL-encode IDs as path components.

SDK options are local. There is no settings request, remote enablement response, polling or refresh API. The client controls screenshots, file allowances and an optional replay provider. The service validates credentials and enforces its own acceptance policy on every request.

Local `uploadLimits` defaults to 10 files, 3,145,728 bytes per file and 3,145,728 bytes combined. Its fields are `maxFiles`, `maxFileBytes` and `maxTotalFileBytes`. JavaScript overrides supply all three; native helper constructors use defaults for omitted fields. Values must be nonnegative safe integers; any zero disables file parts, including empty files. Invalid local limits reject setup. The SDK checks count and known per-file/total sizes before reading file contents, capture or upload. The service must check actual received bytes too, including plain HTML. Local allowances do not increase a gateway or server's request-size limit.

Ordinary data/diagnostics use JSON; form fields/files use multipart at:

```http
POST /v1/sdk/teams/{teamId}/relays/{relayId}
Content-Type: application/json
X-Relay-Key: your-publishable-key
```

### Request body and Content-Type

| Request | Actual body | Request Content-Type |
| --- | --- | --- |
| SDK string, finite JSON or automatic diagnostic | Version-2 JSON object containing data and metadata | `application/json` |
| SDK FormData / native or Flutter RelayFormData / browser File or Blob / Flutter RelayFile | Original multipart fields/files plus `_relay_metadata` | `multipart/form-data; boundary=...` |
| Screenshot ticket or replay handshake/completion | JSON descriptor | `application/json` |
| Screenshot/replay binary upload | Ticket fields plus a PNG/MP4 file part | `multipart/form-data; boundary=...`; file part is `image/png` or `video/mp4` |
| Plain HTML POST with default encoding | URL-encoded named fields | `application/x-www-form-urlencoded` |
| Plain HTML with `enctype`/submit-button `formenctype` set to multipart | Original fields and file parts | `multipart/form-data; boundary=...` |

`send('hello')` preserves `data` as the string `hello` inside a JSON envelope, which uses `application/json`.

Let the SDK/transport generate the matching multipart boundary; do not set that header yourself. Each file part has its own MIME type, such as `text/plain` or `image/png`, which does not replace the request's multipart Content-Type.

**Android React Native uploads (`0.1.4` and later):** multipart forms, PNG and replay MP4 share an SDK-local native transport backed by React Native's existing OkHttp dependency. Each body write opens a fresh URI stream and checks the inspected file length, including normal HTTP connection recovery. Binary data stays native, boundaries are generated automatically, and the SDK adds no retry loop or `Expect: 100-continue` header. Servers need no special `100 Continue` handling. JSON, iOS and web keep their existing transports.

Versions through npm `0.1.3` use the earlier `100 Continue` workaround. Upgrade core and replay together to `0.1.4` or later and rebuild native apps because the internal bridge has changed.

For browser use, allow the intended origins through CORS with POST/OPTIONS and the Content-Type/X-Relay-Key headers. Browser requests omit cookies and reject redirects. Apply CORS headers to error responses too, so browsers can read their status. Binary upload endpoints need their own CORS responses; capability downloads need GET/HEAD/OPTIONS and Range support. API CORS does not grant access to third-party image/font assets used during DOM capture. The host's Content Security Policy must permit the API connection.

## SDK envelope

```json
{
  "schemaVersion": 2,
  "submissionId": "019a0000-0000-7000-8000-000000000001",
  "invokedAt": "2026-11-30T10:00:00.000Z",
  "kind": "data",
  "data": { "message": "The checkout button did not respond", "rating": 3 },
  "app": { "id": "com.example.app", "version": "1.0", "build": "1" },
  "sdk": { "name": "@feedbackrelay/web", "version": "0.1.2", "platform": "web" },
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

App identity is optional configuration. JavaScript `0.1.2` infers the iOS bundle ID, Android package ID or browser origin (scheme, host and port, without path/query/fragment); unavailable/opaque identity uses `unknown`. An explicit `appId` overrides it. React Native web uses the canonical browser client and reports `@feedbackrelay/web` / `sdk.platform: "web"`, including browser multipart encoding. Its native targets continue reporting `react-native`.

Flutter uses SDK name `feedbackrelay`, package version `0.1.0` and platform `flutter` on Android, iOS and web. Its device fields describe the underlying target. Package versions are independent of the envelope's schemaVersion.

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

## Local collection observer

The optional per-send `onCollected` callback runs after data normalization, diagnostics, file preparation, optional PNG capture and final size validation, before any ticket, storage upload or event HTTP request. Completed collection emits it once per attempt, including a retry. Failure/cancellation before that point emits none. Swift/Kotlin/JavaScript receive JSON and optional PNG arguments; Flutter receives one `RelayCollected` containing those values.

The JSON argument (`RelayCollected.json` on Flutter) is an immutable string:

| Snapshot key | Contents |
| --- | --- |
| `submission` | The version-2 envelope above. For multipart, `data` is absent. A captured PNG has only `mimeType`, `width`, `height` and `byteSize`; no upload ticket exists yet. |
| `formData` | Multipart only: ordered `{name, value}` text entries or `{name, file: {name, mimeType, byteSize}}` descriptors, preserving repeated names. |

This JSON adds no publishable key, upload permission, binary bytes or internal/local URI. Explicit caller data/context remain intact. It contains no replay video or later media status.

The optional PNG value (`RelayCollected.screenshot` on Flutter) supplies the actual captured image separately:

| Platform | Callback | PNG ownership |
| --- | --- | --- |
| Swift | `@MainActor @Sendable (String, Data?) throws -> Void` | Data value can be retained; host changes do not alter delivery data. |
| Kotlin | `(String, ByteArray?) -> Unit` on main | Detached byte copy owned by the host; mutation does not affect delivery. |
| Web | `onCollected(json: string, screenshot?: Blob)` | Immutable Blob can be retained; host creates/revokes its own object URL. |
| React Native | `onCollected(json: string, screenshot?: string \| Blob)` | Native: borrowed SDK URI, readable **only synchronously inside the callback**; copy before return and never move/delete it. Web: immutable Blob can be retained; host creates/revokes any display URL. |
| Flutter | `onCollected(RelayCollected collected)` with `json` and optional `screenshot` | Host-owned `Uint8List` PNG copy; retaining/mutating it does not change delivery bytes. |

No PNG value is available when capture is disabled/failed or a replay provider replaces PNG. It reuses the selected capture, adding no recapture, JSON/base64 media or transport change. File attachments are still descriptors here, not their contents. The host owns its viewer and retained images/files; release them when replacing/closing it. Video playback uses the optional recorder's local preview API.

Observer throws/rejected Promises are contained; JavaScript does not await the callback. Flutter also observes a returned Future's errors without awaiting it. In native RN, neither an async callback nor an async file copy extends the URI borrow. Cancellation is checked afterward. Omitting the observer adds no preview serialization or observer-only PNG copy. A local preview is not a receipt or proof of acceptance.

## Strict data and context

`send` detects input automatically. Finite JSON (null, booleans, strings, finite numbers, arrays and string-keyed objects) is preserved exactly. JavaScript exact objects are plain data objects/dense arrays. Errors, cycles, dates, collections and custom native objects use bounded diagnostic normalization. Valid JSON that exceeds size/depth/node limits fails; it does not fall back to truncation. FormData/File/Blob and native RelayFormData take the multipart path, not diagnostic normalization.

Swift accepts Any? and typed JSONValue; nil/Optional.none maps to JSON null and Optional.some preserves JSON values. Kotlin Char/CharSequence (including StringBuilder/Android Editable) becomes exact text. Other JSON-compatible values include ordinary primitive numbers, maps/lists/native arrays and JSONObject/JSONArray with string keys. Native arrays, including ByteArray, become JSON arrays unless explicitly appended as attachments. Native objects are inspected only through safe selected/stored fields; private platform internals and ordinary getters are not read. Use explicit dictionaries/maps when exact field selection matters.

Flutter accepts Dart finite JSON scalars, lists and string-keyed Maps, plus explicit `RelayFormData` for multipart files. Errors/cycles/non-JSON values normalize automatically. Dart release builds do not provide general app-object field reflection: unknown custom objects become bounded type summaries without implicit getters or `toJson`. Supply selected Maps or call a host-chosen conversion explicitly when fields are needed. The optional `stackTrace` argument preserves an available caught trace. Its bounded capture-permission history covers 64 recent new IDs; originally prohibited, unknown or evicted retry IDs cannot enable PNG/replay capture.

`setContext` replaces stored context. `clearContext` empties it. Per-send context replaces stored context for that send, rather than merging. Data and context are snapshotted at the call; later edits do not change in-flight values. Rejected context does not replace valid stored context. Exact data and context are not redacted; normalized diagnostics use the rules below.

| Limit | Maximum |
| --- | --- |
| Strict data | 64 KiB encoded JSON |
| Context | 64 KiB encoded JSON object |
| Strict nesting / values | 32 levels / 10,000 values |
| Diagnostic envelope | 32 KiB |
| Final JSON | 128 KiB |
| Receipt/upload response | 64 KiB |
| PNG | 8 MiB |
| Active sends per client | 4 |
| Caller multipart parts | 1,000 |
| Multipart field names/text values | 64 KiB |
| Field name / filename / MIME | 128 / 255 / 127 UTF-8 bytes |

Individual limits do not override the final JSON limit. For example, two near-64 KiB values can exceed 128 KiB after metadata is added. Numbers use platform floating-point precision; use strings for exact decimals and identifiers.

## Multipart fields and files

Browser/RN FormData and native/Flutter RelayFormData preserve original field order, repeated names and binary files. Text parts remain strings; choose JSON when values must retain numeric/boolean types. A top-level browser File/Blob becomes a multipart `file` part; File keeps its name and a Blob uses `blob`. Empty file parts are preserved and count toward limits, including an unselected browser file input's empty part. If the app wants to omit these empty parts, remove them before calling send. Do not place file bytes in JSON/base64. Binary values nested inside a diagnostic object are summaries, not uploaded attachments.

Flutter files use `RelayFile.bytes` or an existing readable native file/content URI. A top-level RelayFile becomes a multipart `file` part. Flutter web uses byte attachments. Caller files/grants remain host-owned, and the host must retain them for explicit retries.

SDK final submission uses `Content-Type: multipart/form-data` with a transport-generated boundary and `X-Relay-Key`. Original parts are followed by one reserved text part named `_relay_metadata`. Its value is the schema-version-2 JSON envelope with `kind: "data"` and **no `data` member**. It contains identity, diagnostics, context and optional screenshot descriptor/uploadId. The service reads text/file content from the actual multipart parts. Never manually set the multipart Content-Type without its boundary.

The SDK rejects caller fields beginning `_relay_`. An enhanced HTML form must remove its hidden `_relay_key` before passing FormData to the SDK. Plain HTML instead uses that field to authenticate scope. Treat filenames as metadata, not storage paths. Field names are limited to 128 UTF-8 bytes, filenames to 255 and MIME types to 127; CR, LF and NUL are invalid. Native multipart text, names and local paths must be valid Unicode; malformed text returns invalid-data instead of changing during encoding. JSON preserves escaped code units. The SDK does not open a file picker.

Native React Native 0.86 transport URL-encodes the entire filename, including percent signs. When `sdk.platform` is `react-native`, the service must decode a filename once; preserve browser (including RN web), plain-HTML and standalone native filenames without this decoding. Native RN field names reject control characters, quotes and backslashes because its installed transport does not escape them; the installed RN transport handles the upload.

Keep host-owned files readable and unchanged until the send finishes or is canceled. Retrying also requires the original files to remain available. SDK cleanup does not delete caller-owned files. Browser File/Blob data is immutable; form entries are snapshotted before network work. Screenshot capture is separate and still uses its own ticket/upload flow before multipart finalization.

Local file allowances and structural guards (1,000 caller parts and 64 KiB field names/text values) protect device/transport resources. The service independently enforces actual count, per-file/total sizes and its raw request limit. Raising a local allowance does not raise an API gateway/Lambda request budget. Larger attachments may require a direct-upload protocol and backend design; do not truncate or normalize file bytes.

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
| Flutter | Dart scalars, collections, dates, errors and an explicitly supplied StackTrace. Unknown app objects use type summaries; there is no general stored-field reflection or implicit `toJson`. |

Limits: 8 levels, 500 nodes, 50 entries per container, 8 KiB strings, 32 KiB envelope and a soft 25 ms inspection budget. `truncated` indicates omitted/bounded data. Binary bytes are not embedded.

Common credential keys are redacted. Secrets inside strings, stacks, screenshots or unrecognized fields are not detected. Normalizers avoid ordinary getters and custom serialization where possible, but proxies, iterators, error formatters and native implementations can still execute host code. Such work cannot always be interrupted. Prefer small selected objects; keep application error recovery separate from failure to send a diagnostic.

## Screenshots and upload

For a client without replay, PNG capture is permitted by its local screenshot option and per-send restriction. A client-wide prohibition cannot be overridden by a send. Capture has a five-second waiting budget and is best effort. Missing host, protected content, capture failure or deadline permits data-only submission. Late capture results are discarded. A replay provider replaces this PNG path; it never falls back to PNG.

Standalone native PNG capture requires the explicitly supplied UIWindow/Activity; native React Native and Flutter select their active engine's host internally. Native images are not redacted. Android honors FLAG_SECURE, uses PixelCopy on API 26+, and ordinary View rendering on API 24–25. Hardware surfaces can be missing. UIKit/browser drawing cannot guarantee CPU preemption when canceled.

The browser implementation, also used by RN web, lazily loads its DOM renderer. It excludes password fields, `data-relay-private`, configured private selectors and all iframe content, including exclusions found in open shadow roots. Private slots omit their owning shadow component. It does not change the live page or request screen sharing. CSS/cross-origin/video/canvas limitations remain; existing page assets may be fetched during rendering.

Flutter web instead requires a `RelayCaptureSource` attached through a nonvisual `RelayCaptureBoundary`. It captures that painted Flutter subtree; separate HTML/platform views can be absent. DOM private selectors do not mask Flutter canvas content. Without a source, ordinary delivery still works without an image. Its renderer operation remains busy until actual completion, including after the five-second waiting budget.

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

The SDK sends ticket fields plus a binary PNG `file` in multipart form data to `url`, without `X-Relay-Key`. It then finalizes at the relay URL using JSON or multipart metadata with the PNG descriptor and `uploadId`. No base64, arbitrary screenshot URL or caller bucket is accepted as report metadata. Temporary RN files stay SDK-owned until upload/finalization completes or cancellation cleans them up. An observer may borrow the PNG URI only during its synchronous callback; it must copy rather than retain that URI.

Upload failure fails the send; it does not silently remove a selected capture. An oversized image returns `screenshot-too-large`. The host can offer an explicit retry with capture disabled and the same submission ID. The app owns file selection, previews and retry input; the SDK keeps no persistent queue.

## Optional ten-second replay

Replay is a separate opt-in module for foreground app capture. Core SDKs do not start a recorder or add video dependencies. Android protected windows are not captured. A recorder retains at most the ten seconds before an event; startup, suspension, resource pressure or capture failures can leave less history. No audio, gestures, screen-sharing prompt or SDK UI is added.

The host supplies the recorder through the client's local `replay` option. Clients using the same backend, team, app and FPS policy can share one recorder; different scopes must not share history. Only one capture pipeline runs per native process/browser page. A conflicting scope/FPS policy or a still-retiring pipeline can omit video. Each client owns its attachment, so detaching one must not destroy a recorder used by another. The client/per-send screenshot prohibition also prohibits video. When replay is selected, it replaces PNG capture even if replay is unavailable or omitted. There is no PNG fallback.

Automatic frame rate starts at one frame per second (fps) and adapts between 1 and 5 fps. A fixed rate is an integer from 1 to 10 fps. Invalid rates, including zero, fall back to automatic mode; zero is not an off mode. History length is fixed at ten seconds. Video is silent H.264 MP4, with a longest edge of at most 720 pixels, a 2 MiB clip limit and a target bitrate of 500 kbit/s. At 500,000 bits/s, ten seconds targets about 625,000 bytes (610.35 KiB) before MP4 overhead. Actual encoder output varies; the 2 MiB clip cap still applies.

Recorder resources are bounded: a 2 MiB rolling buffer, at most 8 MiB of retained clip data, four frozen clips and one media worker. A frozen clip expires after 60 seconds; a media job has a 30-second budget. All limits apply together, so the byte budget can omit clips before four leases are occupied. These are SDK-controlled compressed/retained-data limits, not a process RAM cap: renderer/raster copies and OS codec/GPU buffers add memory. CPU use, peak process RAM and battery impact have not been benchmarked for this revision. The host can clear history or destroy the recorder, including on logout; it must not keep another user's history available to later events. On web, shared recorders combine attached clients' private selectors; adding a stricter exclusion clears older history and cancels retained clips. Password/private/iframe exclusions still apply to every frame.

The optional recorder exposes read-only `currentFPS` (Swift/web/RN) or `currentFps` (Kotlin). It reports the selected adaptive/fixed capture target, not measured/encoded/delivered FPS, and is nil/undefined when recording is inactive, unavailable, backgrounded or destroyed. It adds no SDK timer or uploaded field. Hosts may read it to update their own UI; zero remains invalid as a recording mode.

### Automatic FPS rules

Auto starts at 1 FPS and can select 1–5 FPS. It does not rise just because recording has run for a while. The controller needs three qualifying checks before each increase of one FPS; load or missed work can keep it at 1 indefinitely. Checks are at least about 2.5 seconds apart while recording, but capture/main-thread delays can postpone them. The first iOS check can occur at startup, so the first increase is not guaranteed at exactly 7.5 seconds.

All three controllers target **50 ms of elapsed capture work per second**; this is not a CPU percentage guarantee. Before other constraints, a higher rate needs these frame costs:

| Target | Frame cost that fits 50 ms/second |
| --- | --- |
| 2 FPS | At most 25 ms |
| 3 FPS | At most 50/3 ms (about 16.67 ms) |
| 4 FPS | At most 12.5 ms |
| 5 FPS | At most 10 ms |

A cost over 25 ms therefore prevents an increase from 1 to 2. Each platform measures cost and pressure differently:

#### iOS

Every eligible timer check at least 2.5 seconds after the previous one computes a cap from the last UIKit frame rendering time: `floor(50 / max(0.001, captureCostMs))`, limited to 1–5.

- Force the cap to 1 for Low Power Mode, serious/critical thermal state, app allocation headroom below 64 MiB, known battery at or below 20%, normalized app CPU at least 50%, or worst extra timer delay at least 100 ms.
- Otherwise limit the cap to at most 2 for normalized app CPU at least 25%, extra timer delay at least 50 ms, or encoder completion latency at least 200 ms.
- At a check, reduce immediately to a lower cap. Raise by one only after three checks whose cap exceeds the current rate; reaching the cap resets that count.

Normalized app CPU is the change in process CPU time divided by elapsed time and active processor count. Timer delay is the largest delay beyond the expected 100 ms tick since the last check. Battery is cached for up to 60 seconds; an unknown negative battery value does not constrain the rate. Encoder latency is elapsed completion time, not measured encoder CPU use.

#### Android

Checks run on capture opportunities at least 2.5 seconds apart. Frame cost includes capture/encoding handoff time and is smoothed as 75% previous cost + 25% latest cost. The cost cap is `floor(50 / frameCostMs)`, limited to 1–5; a missing, zero, negative or invalid cost keeps the cap at 1.

- Force the cap to 1 for capture-budget/resource pressure, used Java heap above 80% of maximum, power saver, known battery from 0–14%, or thermal status MODERATE or worse (API 29+). A failed signal read uses this conservative pressure path too.
- App CPU-time change divided by elapsed time above 0.7 caps the rate at 2. This ratio is not divided by processor count and is not the percentage of the whole device's CPU.
- A missed capture opportunity caps at one below the current rate, never below 1. Examples are a tick over 100 ms late, an earlier bitmap still busy or an allocation/budget block.

At a check, reduce immediately to a lower cap. An increase needs three checks with room for a higher rate and no pressure, elevated CPU or missed opportunity. Any of those resets the healthy count, so elevated CPU can keep an existing 1 FPS target at 1 even though its upper cap is 2. Unknown negative battery values do not constrain the rate.

#### Web

Web uses only elapsed capture/encode-enqueue time, smoothed as 75% previous + 25% latest. The standalone SDK supplies DOM-rendered frames; Flutter supplies painted RGBA through the same browser replay controller. After a completed capture, at least 2.5 seconds after the previous check:

- If `costMs × currentFPS > 50`, reduce by one immediately, no lower than 1, and reset the healthy count.
- Otherwise increase by one, no higher than 5, after three checks where `costMs × (currentFPS + 1) ≤ 50`. A check without room for the next rate resets that count.

There are no CPU, RAM or battery reads for this controller. Slow captures delay the checks themselves. Initial rendering/encoder setup can also raise the smoothed cost.

#### React Native, Flutter and fixed rates

Native React Native and Flutter use their underlying iOS/Android controller, with no separate JavaScript/Dart policy. The native policies intentionally differ; browser implementations, including RN web, use the web policy. A fixed 1–10 FPS bypasses automatic rate adjustment, while foreground/privacy rules, memory/byte limits and overload skipping still apply. Neither a fixed nor selected automatic rate guarantees that many encoded/delivered frames. Zero is not an off mode.

Timings from simulators, emulators, Debug builds or development tools are not physical-device performance benchmarks. The selected FPS alone does not reveal which constraint is active. These signals stay local; no FPS/vitals timeline is uploaded.

### Offline local preview

The optional recorder can prepare a playable clip from current history without an event, submission ID, receipt or HTTP upload. `onCollected` separately provides collected JSON and an optional PNG; it never provides video. The app owns playback; the SDK adds no player UI or dependency.

At most one preview request/lease is active. It uses the same export worker, four lease slots, byte budgets and 60-second lifetime as event media, not extra resources. Unsupported/prohibited capture, missing history or busy resources return an omission. Native and Flutter-web clip URIs belong to the SDK and can disappear on release, clear, destroy or expiry; retain the lease or copy media before release if playback must continue. Browser JavaScript hosts, including RN web, receive a Blob and create/revoke their own display URL. The host cleans up its copies and Blob references; their resource use is outside SDK retention budgets. A later send independently freezes event history; preview is not accepted media or a retry occurrence.

### Event first, media afterward

The SDK freezes the available pre-event history, then submits the normal event without a PNG or video bytes in its envelope. After event acceptance, the optional module attempts the replay handshake, upload and completion without making the caller wait for media. The event receipt stays unchanged. Recording/encoding/upload failure cannot reject an already accepted event or change its receipt. No persistent media queue or automatic event retry is added.

Use the same submission ID for a deliberate event retry. Never create a fresh clip from newer activity for that ID. If the original history is no longer available, record an omission rather than substitute new history. The first accepted replay asset is immutable. Ordinary event or media-delivery failures retain the original clip only until its original 60-second expiry for an explicit same-ID retry; they never start an automatic retry.

After a receipt, cancelling the completed send does not stop its separate media job. Destroy that client to cancel its media, or clear the recorder to discard all retained history and media.

### Handshake

Use the event's route and key after event acceptance:

```http
POST /v1/sdk/teams/{teamId}/relays/{relayId}/replays
Content-Type: application/json
X-Relay-Key: your-publishable-key
```

For a prepared clip:

```json
{
  "protocolVersion": 1,
  "submissionId": "019a0000-0000-7000-8000-000000000001",
  "video": {
    "mimeType": "video/mp4",
    "byteSize": 250000,
    "width": 720,
    "height": 405,
    "durationMs": 10000,
    "startedBeforeEventMs": 10000,
    "endedBeforeEventMs": 0
  }
}
```

Dimensions and byte size are positive integers, bounded by 720 pixels per edge and 2 MiB. Duration is an integer from 1 to 10,000 milliseconds. Both offsets are integer milliseconds from 0 to 10,000 before event invocation; `startedBeforeEventMs - endedBeforeEventMs` must match duration within 1 ms for rounding. The actual MP4 duration must not exceed ten seconds. The service must validate stored MP4 bytes, duration, dimensions, size and submission ownership; metadata alone is not proof of a valid video.

When no clip can be attached, send an omission instead of `video`:

```json
{
  "protocolVersion": 1,
  "submissionId": "019a0000-0000-7000-8000-000000000001",
  "omitted": "no-history"
}
```

An omission reason contains 1–64 printable ASCII characters. Examples include `unsupported-platform`, `encoder-unavailable`, `no-history`, `resource-limit` and `retry-history-unavailable`; these are diagnostic reasons, not a required public enum.

The response is a media record, separate from the event receipt:

```json
{
  "id": "issued-replay-id",
  "status": "pending",
  "upload": {
    "url": "https://your-private-upload-host.example.com/",
    "fields": { "key": "issued-video-key", "policy": "issued-policy" }
  }
}
```

Status is `pending`, `ready`, `omitted`, `failed` or `expired`. `upload` is present only when an upload is needed. Upload its fields and the binary MP4 `file` as multipart to `url`, without `X-Relay-Key`. Then request completion:

```http
POST /v1/sdk/teams/{teamId}/relays/{relayId}/replays/{id}/complete
Content-Type: application/json
X-Relay-Key: your-publishable-key
```

```json
{}
```

Completion uses the media record's ID and returns its media status. The client accepts completion only when its returned ID matches the ticket and status is ready; otherwise the media attempt failed. The service must verify stored bytes and atomically preserve the first accepted asset. Capture/encoder omissions are reported best effort; network delivery failures can leave status pending or unknown without another omission request. A missing media record means unattached/unknown, not a successful upload. No per-send media-completion callback is added. The service needs private media storage, expiring upload permissions, idempotency and cleanup for failed/abandoned uploads. The event's JSON envelope and receipt do not gain replay fields.

## Retry, cancellation and server responsibilities

The host owns retry input. Retries use the same client/relay; replacing a client or switching destinations must clear retry state. Let the SDK create a new UUID for new work; reuse the error's submission ID only for a retry of that occurrence. A retry snapshots current diagnostics and, for ordinary clients, a new PNG. Replay retries keep the original event history; they never attach newly recorded activity to an old submission ID. The first server-accepted payload and accepted replay asset must remain immutable.

The service must atomically deduplicate `(teamId, submissionId)`, return the original receipt for repeated acceptance and reject ID reuse under another relay. A canceled/timed-out request might already be accepted. Client cancellation cannot retract it. `destroy` cancels owned work and prevents future sends; a fifth active send fails as busy. There is no automatic retry or offline queue.

Send error codes include `invalid-data`, `invalid-options`, `busy`, `cancelled`, `destroyed`, `delivery` and `screenshot-too-large`. Swift also uses `configuration` for invalid client setup. Web/RN send codes exclude `configuration`; their client setup validation throws `TypeError`. Show useful feedback in your UI. A receipt is the acceptance signal; the original application error and a reporting error are separate concerns.

SDK failures do not show UI or install global error handlers. Optional diagnostic/capture failures omit unavailable data; invalid local setup or required delivery failures remain failed sends. Web/RN/Flutter internally observe the original send promise/Future to prevent an ignored send from causing an unhandled rejection, while preserving its failure for callers. Host-created async tasks and chains must handle their own errors. Swift uses throwing async results; Android uses a failed Result callback and contains ordinary callback exceptions. RN can lack a submission ID if the native bridge fails before assigning one. Invalid client/context setup can throw synchronously. OS termination, exhausted memory and arbitrary host traps cannot be made recoverable by the SDK.

Production needs tenant-scoped authorization, key validation/revocation, rate/storage limits, upload tickets bound to the submission, PNG verification, private storage and cleanup. Recheck key validity and service limits during acceptance. A publishable key cannot prevent forged/spam requests. These protections belong in the service; the local fixture is not production infrastructure.

## Plain HTML submission

The plain-HTML service contract accepts `application/x-www-form-urlencoded` or `multipart/form-data` with files at the same relay POST URL. The reserved `_relay_key` field supplies the publishable key and is removed from submitted data. Other `_relay_` names are reserved. Ordinary repeated text names remain repeatable values; text stays strings and file parts stay binary. The service must enforce its attachment policy for HTML too.

No JavaScript, SDK installation or script tag is needed. A deployed compatible service must implement this route; this repository does not deploy the production backend. There is no SDK envelope, device diagnostic collection or screenshot; the service wraps accepted fields as a data submission and generates its ID. Return the same JSON receipt/error format, not redirects or hosted success pages. The browser displays JSON after native navigation. Without a caller-supplied SDK submission ID, resubmitting a native HTML form is a new occurrence.

## Device information and units

Core diagnostics are copied for each send. The iOS network snapshot uses a short-lived probe. A manual retry takes fresh readings. Without a native window/Activity, window-specific values are omitted. Core diagnostic collection adds no polling, speed tests, file scans, profiling, permission requests or dependencies. Optional replay uses local resource/capture signals to control frame rate; no device-vitals timeline is uploaded.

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

To display native battery percentage, multiply an available `batteryLevel` by 100. An absent reading means unavailable, not 0%; simulators/emulators may provide no battery reading. Web intentionally omits battery rather than requesting a separate API.

`viewport` contains `width`, `height`, `scale` and `orientation` (`portrait` or `landscape`). Width and height are **points on iOS**, **dp on Android** and **CSS pixels on web**. Scale is screen density or the browser's device pixel ratio.

Native SDKs also collect these readings. React Native and native Flutter inherit the same fields for their underlying OS; they add no second native collector.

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

Screenshot width and height are **PNG pixels**. They are not guaranteed to equal viewport size multiplied by scale: iOS limits the longest image edge to 1440 pixels and encoded output to 8 MiB; Android limits the longest edge to 1600 pixels; standalone web limits its rendering scale to 2. Flutter web reads its painted subtree directly after a frame, using the selected Flutter view's pixel ratio capped at 2 and a 1600-pixel maximum longer edge. Flutter web raw replay remains at most one pixel per logical pixel and 720 pixels on the longer edge.

The SDK omits disk space, device uptime/boot time, keyboard inventories, permission inventories, assistive-technology inventories, user-assigned device names, persistent identifiers, location, timezone, Wi-Fi names, IP addresses, clipboard, intercepted requests and logs. Web also omits battery, physical network type, full page URL and site-storage usage. No combined device fingerprint is created. A host may add identifying values through context, but must decide how to handle and disclose that data.

Keep the iOS privacy manifests and Android normal networking permissions. Diagnostic snapshots need no runtime permission prompt or additional entitlement. The replay addon separately declares reason 35F9.1 for elapsed in-app timing; it sends relative event intervals, not device boot time. [Apple's required-reason documentation](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype) describes this permitted use. Host privacy disclosures must describe the data actually sent; iOS recording also needs host consent/indication as explained in the [SDK privacy guide](README.md#privacy-and-limits). A service that validates device keys must allow these optional fields.
