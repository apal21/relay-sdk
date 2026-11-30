# Relay SDKs

These SDKs send data directly to a compatible Relay API. They add no screens or form fields. Build your UI in your app and call the SDK when the user submits, or call it from an existing error handler.

## Choose a platform

| Platform | Guide | Runtime dependencies |
| --- | --- | --- |
| iOS | [Swift](ios/README.md) | System frameworks |
| Android | [Kotlin](android/README.md) | Android/Java platform APIs |
| React Native | [React Native](react-native/README.md) | The host's React Native runtime; native code reuses the Swift/Kotlin SDKs |
| Web | [TypeScript and HTML](web/README.md) | Lazy screenshot renderer; no UI framework |

Each guide covers installation, JSON/errors/files, retries, cancellation and checks. Packages are unpublished. Licensing remains `UNLICENSED`.

## One send method

| Input | Handling |
| --- | --- |
| JSON with finite numbers | Preserved exactly; limits fail instead of truncating data |
| Error, circular object or custom native object | Automatic size-limited diagnostic summary with cycle references, special-value markers and common credential-key redaction |
| FormData / native RelayFormData | Original text parts, repeated fields and binary files sent as multipart |
| Browser File or Blob | A multipart file field named `file` |

Call `send` directly; no mode flag or conversion step is needed. Do not stringify errors: their cause/stack may be lost. Oversized/deep valid JSON is rejected; it never silently becomes truncated diagnostics. Context remains strict JSON.

Diagnostic conversion is intentionally incomplete and cannot detect every secret or safely inspect every custom implementation. Exact JSON, form fields/files and context are not redacted. Use multipart data to attach files; placing a binary value inside an arbitrary object does not upload its contents.

Each client has one required, immutable relay ID and allows up to four active sends. Use separate clients for separate destinations; each owns its context and resources. Each send fetches fresh settings; no initialization request, persistent configuration cache or refresh method is needed.

## Configure a client

Supply `teamId`, `relayId` and `publishableKey` at initialization. `send(data, options)` uses that fixed relay; changing destinations requires a new client. JavaScript also requires `appId`; native SDKs can read the bundle/package identity. `baseUrl` defaults to `https://api.feedbackrelay.app`. That address is a default, not a claim that a production service or account is available.

A compatible service must implement the [version-2 JSON and multipart contract](CONTRACT.md). Get the team/relay/key from that service. A publishable key identifies where submissions go; it does not prove they came from your app.

The service may advertise `uploadLimits: { maxFiles, maxFileBytes, maxTotalFileBytes }`. When advertised, all three values must be nonnegative safe integers (any zero disables file parts). If an otherwise valid enabled GET omits uploadLimits, the SDK defaults to 10 files, 3 MiB per file and 3 MiB combined. Backend values can raise or lower those defaults; they are not a fixed ceiling. The SDK checks these limits after GET, before file reads, capture or upload. The service must check received files too, including HTML submissions. Invalid limits or a failed/disabled GET stop the send.

You can set app version/build, strict JSON context and a global screenshot restriction. A per-send context replaces the stored context for that send. A per-send screenshot flag can prohibit capture; it cannot override the backend or client-wide prohibition.

## Parameters and why they exist

Swift uses `ID`/`URL` spellings, such as `teamID` and `baseURL`. Other SDKs use `teamId` and `baseUrl`.

| Initialization parameter | Required/default | Purpose and necessity |
| --- | --- | --- |
| `teamId` | Required everywhere | Team scope in the current API route. Removing it would require changing backend routing. |
| `relayId` | Required everywhere | The destination for this client. Create another client for another relay. |
| `publishableKey` | Required everywhere | A revocable submission credential. It is public and does not prove app authenticity. |
| `appId` | Required on web/RN; optional override on Swift/Kotlin | Stable source-app metadata, not authorization. Native defaults are bundle/package IDs. |
| `baseUrl` | Default: `https://api.feedbackrelay.app` | Optional override for local testing and compatible deployments. |
| `appVersion`, `appBuild` | Optional | Release metadata for diagnosing regressions. Native collectors, including RN, read host defaults; web supplies them explicitly. |
| `context` | Default: empty object | Optional explicit values reused by later sends, such as user ID or screen name. |
| `screenshot` / native `screenshotEnabled` | Default: capture allowed locally | Optional privacy restriction. Capture also requires backend permission; local enabling cannot override a prohibition. |
| `privateSelectors` | Web only; default: empty array | Additional CSS selectors to hide in screenshots without changing the live page. Password/private/iframe exclusions already apply. |
| `requestTimeout` | Swift only; default: 30 seconds | Optional limit for network requests. |
| `connectTimeoutMillis`, `readTimeoutMillis` | Kotlin only; defaults: 15,000 / 30,000 | Optional connection/read limits. Keep the defaults unless the host needs different limits. |

Sending normally needs `data` and, on Kotlin, a result callback. The remaining controls are optional:

| Send parameter | Purpose |
| --- | --- |
| `data` | The JSON value, string, error/object or multipart data to deliver. |
| `options.submissionId` | Reuse the failed occurrence's ID for a deliberate retry. New sends generate it automatically. Swift spells this `submissionID`. |
| `options.context` | Replace stored context for this send only. Omit it to use the stored context. |
| `options.screenshot` / native `screenshotEnabled` | Prohibit capture for this send without changing future sends. Omit it to inherit existing restrictions. |
| `options.signal` | Web/RN cancellation through AbortSignal. Swift uses Task cancellation; Kotlin returns a RelayOperation with cancel(). |
| Swift `from: UIWindow?` | Optional explicit window for capture/window diagnostics; omitted means no window capture. |
| Kotlin `activity: Activity?` | Optional screen for capture/window diagnostics; omitted means no screen capture. |
| Kotlin result `callback` | Required success/failure result without a coroutine dependency. It runs on the main thread. |

Kotlin also needs the host `Application` when creating the client, for app information and system services without retaining an Activity.

For file parts, a field name identifies the form field. Browser File/Blob and RN FormData use their standard file metadata. Native byte attachments need a filename; local File/URL inputs can use their own name, while Kotlin Uri inputs require one. MIME type describes the file contents and defaults to `application/octet-stream` in the native builders. Text parts need only a name and value.

The SDK generates new submission IDs, invocation timestamps, input kind, SDK/device metadata, screenshot dimensions and HTTP headers. Supply a submission ID only for retry; the service generates the receipt id and receivedAt. Backend `enabled`, screenshot permission and upload limits are service settings, not initialization parameters.

The smallest current setup is team, relay and key, plus appId on web/RN. Privacy, retry and cancellation controls remain optional.

## Submission flow

1. Copy explicit data/context and collect available diagnostics.
2. Fetch relay settings using `GET` at the relay URL. Invalid settings or a disabled relay stop the send before capture.
3. Check file count/sizes against the effective limits before file reads, capture or upload.
4. Capture an app-only screenshot if all restrictions allow it. Capture failure or a five-second deadline permits a submission without an image.
5. If a screenshot exists, obtain a ticket and upload its PNG first. Final submission uses JSON for ordinary data, or multipart for form fields/files, at the same URL used for settings.
6. Return a receipt only after acceptance. Your app chooses how to show the result.

An image upload failure fails the submission. It is not silently dropped. For an oversized image, your app can offer a retry without capture. There is no automatic retry or persistent queue.

## IDs, retry and cancellation

`relayId` is required at initialization and fixes the destination configuration. Sending takes only data/options; it cannot change the relay. `submissionId` identifies one occurrence. Let the SDK generate a submission ID for new work. If delivery fails, preserve the original input/files and the ID on the send error for a deliberate retry. Do not reuse the ID for a new occurrence.

A retry fetches fresh settings and takes fresh snapshots. The server must deduplicate team/submission IDs: if an earlier attempt was accepted before its response was lost, retry returns the original receipt. Cancellation stops owned work where possible, but cannot retract data already accepted.

JavaScript uses an `AbortSignal`, Swift uses Task cancellation, and Kotlin returns a cancelable operation. `destroy()` is terminal, idempotent and cancels owned work. Clear identity context on logout; cancel old identity's in-flight work first if it must not finish.

## Privacy and limits

Screenshots may contain personal information. Native images have no automatic masking. Web excludes password fields, iframes, `data-relay-private` elements and configured private selectors; DOM rendering remains approximate. No screen-sharing request is used.

Device details are collected once per send from a fixed list, without a permission prompt or background monitoring. Missing values remain absent. No persistent device IDs, user-assigned names, location, clipboard, disk scans, intercepted logs or network traffic are collected. See the [field reference](CONTRACT.md#device-information-and-units) for units and platform differences. Host apps still need accurate privacy disclosures.

Limits are 64 KiB each for exact JSON/context, 32 levels/10,000 values for exact JSON, 32 KiB for diagnostic output, 128 KiB for JSON metadata and 8 MiB for a captured PNG. The backend advertises attachment allowances; client preflight is not an abuse boundary. Multipart structural guards remain 1,000 caller parts and 64 KiB field names/text values. Size limits use encoded UTF-8 bytes. The service must enforce its own validation, permissions and abuse controls.

Plain HTML can submit named fields and files without JavaScript; it has no SDK diagnostics or screenshot. See the [web guide](web/README.md#plain-html-without-javascript).
