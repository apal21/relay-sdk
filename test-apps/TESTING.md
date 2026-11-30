# Relay test checklist

This is an expected-behavior checklist, not a record of completed tests. The current local-options/replay revision was checked by compilation/package/syntax checks only; runtime checks below are deferred.

When running those checks, keep the [local endpoint](server/README.md) running. Test web, Kotlin Android, Swift iOS, Expo Android, Expo iOS and Expo Web **one at a time**. Use synthetic data. App controls vary; API-only cases belong in SDK tests rather than adding SDK UI to expose them.

## Core send cases

`send` detects exact JSON, diagnostic objects and multipart data automatically. There is no diagnostic flag. Error/circular inputs should produce size-limited diagnostics; oversized/deep valid JSON must fail without truncation.

| Case | Action | Expected result |
| --- | --- | --- |
| JSON | `contact`; send message/count/boolean/array data | Receipt; stored `kind` is `data`, values retain JSON types |
| String/null/array | Send valid JSON values | Preserved as data; no assumed message/field schema |
| Error | Diagnostic error control; relay `diagnostic` | `kind: diagnostic`, available error message/cause/stack details |
| Circular object | Diagnostic object control | Valid bounded JSON using `$ref`; no serialization crash |
| Special values | Web/Expo diagnostic values | Safe date/collection/number/binary-length markers; no binary bytes embedded |
| Automatic input handling | Send Error/circular/custom input through the ordinary `send` control | Bounded diagnostic envelope; no flag or conversion step |
| Getter | Web throwing-getter sample | Diagnostic summary; the ordinary getter is not invoked |
| Size bound | Oversized/deep valid JSON | `invalid-data`; no silent truncation or fallback to diagnostics |
| No SDK UI | Observe every send | Host screen remains; no modal, preview, gesture or generated fields |
| Quiet background failure | Web/RN SDK regression: ignore a send while the service fails | No unhandled rejection, SDK error UI or false receipt; a later caught await still reports failure |
| Optional-read failure | SDK regressions: device getters or capture geometry fail | Unavailable details/image omitted; valid data can still be sent |
| Callback/runtime fault | Android/RN native regressions throw from callbacks or cleanup | Ordinary exceptions stay contained; cleanup continues and later sends work |

Swift errors expose NSError details, not an original throw-site stack. Kotlin getters/private platform internals are skipped. App-defined stored fields are best effort; map important fields explicitly because R8 may rename/strip them. Exact normalizer limits, hostile objects and cancellation races are also covered by SDK tests.

## Configuration and destinations

| Case | Action | Expected result |
| --- | --- | --- |
| Local options | Connect/Apply with valid URL, team, relay and capture options | Client is local; sends use POST and never fetch settings |
| Server rejection | Use relay `disabled` with capture off | Delivery failure; no false receipt |
| Invalid local options | Bad URL/relay or invalid replay FPS in app controls | Visible validation failure; no silent destination change |
| Missing relay/wrong URL | Mistype input | Visible failure, never false success |
| Separate relays | Web/Expo two-relay control | Two clients submit to their configured destinations |
| Switch relay | Change selector/Apply during pending work | Old client is destroyed, old retry cleared; a new client binds the new relay |
| Concurrency | Web/Expo five waiting sends | Four active per client at most; fifth on that client fails as busy. Cancel remaining work |
| Replace client | Connect/Apply while a wait is active | Old work canceled; late results do not update the new owner |

Ready only confirms client construction. Server inspection shows request order and acceptance. A valid receipt confirms event acceptance; it does not confirm replay upload or completion.

## Context and capture

Run PNG cases with replay off; replay replaces PNG rather than falling back to it.

| Case | Action | Expected result |
| --- | --- | --- |
| Stored context | Set/replace demo context; send | Stored explicit values appear |
| Clear | Clear context; send | Empty context unless a per-send override is selected |
| Override | Per-send replacement where offered | Replaces rather than merges stored context; next ordinary send keeps stored values |
| Invalid context | Native Android non-finite-context control | Rejected; previous valid context remains |
| Snapshot | Start wait, change host values | In-flight data/context do not change |
| Capture | `contact`, allow client/send capture | Descriptor present when capture succeeds; SDK UI is never present |
| Client prohibition | Web/Expo disable client capture and Apply | Per-send enabling cannot restore it |
| Per-send prohibition | Turn off request/allow capture for one send | No screenshot for that send |
| Protected Android | Enable Secure window | No image; data still accepted. Restore it afterward |
| Hostless native | With replay off, omit Activity/window where offered/API test | Data accepted without image/window readings |
| Web privacy | Public/private/password regions in view | Private/password/iframe content excluded; live DOM unchanged |
| Capture failure/deadline | SDK injected tests | Data-only acceptance; late image ignored |

Missing optional device readings are expected. Native screenshots are not automatically redacted. PNG bytes stay internal and the fixture discards them after validation. API24–25/hardware surfaces and intended devices need separate checks.

## Multipart files

| Case | Action | Expected result |
| --- | --- | --- |
| Repeated parts | Send two same-name text/file parts | Order/repeats preserved on wire; server preview includes text and attachment descriptors |
| Native files | Use readable Swift file URL, Kotlin File/Uri or RN FormData URI | Real binary bytes accepted; app-owned files remain afterward |
| Top-level browser file | Send a File/Blob directly | Multipart field `file`, original File name or Blob name `blob` |
| Reserved field | Caller FormData with `_relay_` name | Rejected; enhanced HTML must remove its hidden credential first |
| Local file limits | Set local count/per-file/total limits in an SDK test | SDK rejects excess before sending; server also checks actual bytes |
| Server file rejection | With media off, send files to `small-files` or `uploads-disabled` | Service rejects disallowed files; no false receipt |
| Zero limits | Set any allowance to zero, including with an empty file | Files rejected; JSON/text-only forms still work |
| Empty file parts | Submit an unselected file input/explicit empty file | Part is preserved/counts; no hidden filtering |
| Omitted file limits | Omit local uploadLimits and send files | Defaults of 10 files/3 MiB each/3 MiB total apply |
| Invalid file limits | Null/malformed/negative/unsafe local values | Initialization fails, never silently restored |
| Structural bounds | Exceed text/part/raw-body transport cap | Error, never truncated or converted to diagnostics |
| Unreadable file | Remove/revoke source before send | Actionable failure, no false receipt; do not delete during ordinary in-flight work |
| Files plus screenshot | With replay off, attach a file with capture enabled | Screenshot ticket/upload stays separate; final metadata references it and original files stay multipart |
| Retry | Fail finalization, retain readable files, retry same ID | Original occurrence accepted once; no caller-file deletion |

Use the service's current file allowances (fixture defaults are documented in its guide) and synthetic files; the SDK opens no picker or permission prompt.

## Delivery, retry and lifecycle

| Case | Action | Expected result |
| --- | --- | --- |
| Failure | `fail-once`; send | Delivery error exposes the submission ID |
| Explicit retry | Retry failed original input/ID | One accepted record, same submission ID and retained first receipt |
| New occurrence | Fresh Send after success | New submission ID |
| PNG upload failure | With replay off, `upload-fail` and PNG capture | Send fails; no silent image removal or accepted record |
| Retry without image | Disable per-send capture; retry the same ID | Data can be accepted without screenshot |
| Cancellation | `wait`; Cancel | Owned work ends; host stays usable. It cannot retract already accepted data |
| Destroy | Destroy during wait, then try send | Old work released; retired client refuses sends; Connect creates another |
| Lost response/offline | Stop/restart endpoint around send | Visible failure; manual retry uses same ID. Restart clears fixture receipts |
| Rotation/background | Rotate or background during capture/send | No duplicate/invisible screen; app ownership determines cancellation |
| Accessibility | Large text, landscape, RTL, keyboard/screen reader | App controls remain usable; SDK adds no UI |

Retries do not fetch settings. They reuse the failed submission ID; diagnostics are collected again. The host retains retry input; no SDK draft/queue persists. Preserve app error recovery when diagnostic reporting itself fails.

## Optional local replay

Replay is off by default. Enable its app switch, select auto (1–5 FPS) or fixed 1–10 FPS and Connect/Apply. Move or scroll for a few seconds before sending. The recorder retains at most 10 seconds, has no audio/gesture tracking and replaces PNG capture. It is shared by compatible clients; destroying a client only detaches that client.

| Case | Action | Expected result |
| --- | --- | --- |
| Opt-in | Enable replay and send after interacting | Event receipt first; no PNG; inspect replay separately for readiness or an omission reason |
| Video | Read a ready entry in the server replays array | video/mp4 descriptor, duration at most 10 seconds, byte size and SHA-256; no raw bytes printed |
| Fixed/auto FPS | Reconnect with auto, 1 and 10 | Valid recorder; achieved rate can be lower under load |
| Clear | Clear replay history, then send immediately | No old frames; a short/empty history can be omitted |
| Destroy recorder | Destroy replay recorder, then send | Event still accepted; video omitted; no PNG fallback |
| Media prohibition | Disable media for the client or send | No screenshot or video |
| Background/protection | Background app, or Android Secure window | No protected/background capture; event sending remains usable |
| Async failure | `replay-upload-fail` or `replay-complete-fail` | Event remains accepted; media can stay pending or unknown if a best-effort request fails |
| Replay retry | SDK/API check: retry the same accepted submission ID after media/completion failure | Reuse the original frozen clip within its 60-second lease; no newer history or automatic retry. After expiry, omit video |
| Plain HTML | Submit without SDK enhancement | No recorder, diagnostics, screenshot or replay |

Replay protocol states are `pending`, `ready`, `omitted`, `failed` and `expired`. Ready means the service completed the media association; a local file or successful binary upload alone is not enough. A completion request can fail after the service committed it, so a failed response is not proof that replay failed.

Inspect `/_test/submissions`: this local fixture currently creates `pending`, `ready` and `omitted` records. Its five-minute pending expiry is represented as `omitted` with reason `expired`; its upload/completion failure fixtures leave the record pending. Ready entries include video metadata/hash, and omitted entries include a reason. SDKs also accept a compatible service's terminal `failed` and `expired` states.

Capture/encoder omission reporting is best effort. A failed network request or process exit can leave a pending record or no replay record at all; absence means unknown/unattached, not confirmed omission. A media/completion failure retains the original frozen clip for explicit retry until its original 60-second expiry. Client destruction or clear releases retained media; retry never attaches newer history to an old ID. Cancelling an already completed send does not stop its separate media job. These local leases are separate from the server's pending-record deadline. Manual controls and finite test polling inspect states; the SDK does not poll. Missing codec/platform support does not fail event delivery.

## Browser HTML paths

1. Submit the plain URL-encoded form with JavaScript disabled. The browser navigates to JSON; inspect `source: html`, string values, no SDK diagnostics/screenshot.
2. Repeat with multipart files. Verify original text/repeated fields and accepted attachment byteSize/hash. The fixture hashes/discards bytes; files are not JSON/base64 or screenshots.
3. Return to the app and submit the enhanced FormData form with JavaScript enabled. It stays on the host page; repeated `topic` names stay separate multipart parts (the server preview groups them into an array). Reserved `_relay_` fields are removed by the host before SDK send.
4. HTML re-submission is a new occurrence; it lacks an SDK retry ID. SDK imports remain SSR-safe, but sends need a browser.

## Automated checks

The following commands are for a later runtime-verification pass; they were not executed for the current revision. Run endpoint tests with:

```sh
node --test --test-concurrency=1 test-apps/server/server.test.mjs
```

Use each SDK guide for unit/package/native/browser checks and the platform consumer guide for its build. Run all of them serially. The Swift consumer's UI tests check SDK sends through the app-owned controls; Expo native flows use the installed Expo host; its guide gives the reusable iOS UI-runner command and prerequisites. Recorded passes and unavailable environments belong in [the verification record](../sdk/VALIDATION.md), not assumptions in this checklist.

## Recorded results

The [consumer verification matrix](README.md#verification) and [SDK record](../sdk/VALIDATION.md) separate current compilation/package checks from historical executed tests. Firefox could not launch on the recorded host before SDK assertions ran. The runner reports unavailable engines and exits nonzero instead of treating them as passed.
