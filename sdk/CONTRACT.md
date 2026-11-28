# Report and behavior reference

This is the shared contract for SDK version **0.1.0**. Read a [platform integration guide](README.md#2-choose-a-platform) first if you are installing the SDK. This reference explains the data and lifecycle rules in one place; method names differ by platform.

Choose either a custom submission handler or built-in delivery to a compatible feedback API. They are mutually exclusive. The local examples use handlers; direct delivery requires a deployed service and an issued project ID, form ID and publishable key. Server implementation is outside this repository.

## 1. Terms

| Term | Meaning |
| --- | --- |
| Client | The SDK object, or the React Native singleton, kept alive by the host app. |
| Host app | The app or webpage using the SDK. |
| Context | Extra JSON values the host deliberately supplies, such as a screen name. |
| Draft | The feedback currently open in memory. |
| Report | The data given to the submission handler. |
| Attempt | One Submit action. Retrying a failed draft creates another attempt. |
| Submission handler | The function the SDK calls to accept or deliver a report. |
| Metadata | The report's descriptive fields, excluding binary image bytes. |

## 2. Report fields

This TypeScript-like shape shows the common fields, not a constructor to paste into an app. Use the SDK's own exported types in code.

```ts
interface FeedbackReport {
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
| `id` | A UUID created when the draft opens. It stays the same across retries. A new draft gets a new ID. |
| `invokedAt` | Opening time as a UTC ISO 8601 string. It is not reset on retry. |
| `trigger` | `code` for programmatic opening, `shake` for mobile motion, or `shortcut` for a web key combination. A platform need not produce every value in this shared union. |
| `message` | Feedback text with surrounding whitespace removed. It must be nonempty to submit. |
| `app` | App identity, version and build where available. Native defaults come from the app bundle/package; web requires an explicit app ID. |
| `sdk` | Implementation name, SDK version and integration platform. Names can differ between native implementations; React Native sets `platform` to `react-native`. |
| `device` | The available readings from the allowlist below. Missing values are omitted. |
| `context` | The host's custom JSON values copied for this opening. These cannot replace top-level SDK fields. |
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

Collection happens as part of opening, on a best-effort basis. The SDK does not continuously record device activity. An online/network reading is a hint, not proof that the internet is reachable.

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

Screenshot width and height are **PNG pixels**. They are not guaranteed to equal viewport size multiplied by scale: iOS limits the longest image edge to 1440 pixels and encoded output to 8 MiB; Android limits the longest edge to 1600 pixels; web limits its rendering scale to 2.

The SDK omits user-assigned device names, persistent identifiers, location, Wi-Fi names, clipboard, intercepted requests and logs. Web also omits battery, coarse network type, full page URL and timezone. A host may add identifying values through context, but must decide how to handle and disclose that data.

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

1. Configure one client with either a submission handler or built-in delivery.
2. Open from code, or enable a supported automatic trigger.
3. Record the opening data and request capture before adding SDK UI.
4. Continue with text-only feedback if capture cannot produce an image within its budget.
5. Present one form. Another opening request does not create a second form.

Capture has a five-second waiting budget. Synchronous UIKit drawing cannot be interrupted mid-call; iOS discards results completed after the deadline. Browser DOM rendering also has no true CPU cancellation. Late results are ignored and owned resources are released when work can finish.

Swift opening returns when presentation starts; the result is not an animation-completion or submission receipt. Other SDKs use their documented callback/Promise presentation results. Native opening needs a valid foreground host; React Native iOS programmatic opening currently requires one foreground key window. An unavailable host produces an error/result instead of silently choosing another app window.

Screenshot capture defaults to enabled. Global disabling wins over per-opening options, discards pending image results and removes the active image. Enabling it later does not restore a discarded image.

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

Drafts are in memory only. Upload starts after Submit; there is no background delivery queue or recovery after process death. Cancellation cannot retract a request already accepted by a server.

## 8. Triggers and client cleanup

Automatic triggers default to disabled. They run only in the foreground, have a two-second cooldown and are suppressed while a draft is active.

- iOS shake needs explicit UIKit motion-event forwarding. The helpers do not swizzle methods, replace windows at runtime or take first-responder ownership.
- Android registers its accelerometer listener only for a foreground host, and stops it during feedback, backgrounding or destruction.
- Web shortcuts need an explicit key combination. They ignore editable controls, repeated keys and text composition, and only operate in the focused, visible document. Reserved browser/OS shortcuts may not reach the SDK.

`close()` discards the current draft but leaves the client available. Swift/Kotlin/web `destroy()` permanently ends that client instance; create another before reuse. React Native `shutdown()` releases its client/listeners and allows a later awaited `initialize()`. Native bridge invalidation during a React Native runtime reload is handled separately and releases that bridge's pending work.

## 9. React Native bridge and package layout

The `FeedbackSDK` native module uses React Native's **New Architecture**. **Codegen** is React Native's build tool for generating bindings from the TypeScript native-module specification. These are build requirements, not extra UI libraries.

The bridge exchanges typed events containing report JSON and an optional file URI. Each Submit creates a fresh attempt ID; JavaScript runs the handler and acknowledges success/failure. A report ID identifies the draft across retries; an attempt ID identifies one pending callback. Cancellation invalidates that attempt. Stale acknowledgements are ignored, and listeners are installed before initialization/triggers.

Swift and Kotlin source in `sdk/ios` and `sdk/android` is the source of truth. Packing React Native copies the required native source, resources and manifest into its generated `native/` directory. A packed package works without sibling repository folders. Do not edit generated copies or install another standalone copy of the same native core alongside the React Native package.

Web is an ESM package: it uses JavaScript `import`/`export` and ships TypeScript declarations. It has its own independent UI and capture implementation. Test apps and development dependencies are excluded from shipped SDK runtime artifacts.
