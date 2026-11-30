# Relay test checklist

Keep the [local endpoint](server/README.md) running. Test web, Kotlin Android, Swift iOS, Expo Android, Expo iOS and Expo Web **one at a time**. Use synthetic data. App controls vary; API-only cases belong in SDK tests rather than adding SDK UI to expose them.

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

Swift errors expose NSError details, not an original throw-site stack. Kotlin getters/private platform internals are skipped. App-defined stored fields are best effort; map important fields explicitly because R8 may rename/strip them. Exact normalizer limits, hostile objects and cancellation races are also covered by SDK tests.

## Configuration and destinations

| Case | Action | Expected result |
| --- | --- | --- |
| Fresh settings | Send, edit `relays.json`, send again | Each send makes a new GET; no Refresh/initialization call needed |
| Disabled | Relay `disabled` | Disabled error before capture/upload/final POST |
| Invalid settings | `invalid-config` | Configuration error; no cached fallback |
| Missing relay/wrong URL | Mistype input | Visible failure, never false success |
| Separate relays | Web/Expo two-relay control | Two clients submit to their configured destinations |
| Switch relay | Change selector/Apply during pending work | Old client is destroyed, old retry cleared; a new client binds the new relay |
| Concurrency | Web/Expo five waiting sends | Four active per client at most; fifth on that client fails as busy. Cancel remaining work |
| Replace client | Connect/Apply while a wait is active | Old work canceled; late results do not update the new owner |

Ready only confirms client construction. Server inspection shows request order and acceptance. Do not count a successful GET as a successful submission.

## Context and capture

| Case | Action | Expected result |
| --- | --- | --- |
| Stored context | Set/replace demo context; send | Stored explicit values appear |
| Clear | Clear context; send | Empty context unless a per-send override is selected |
| Override | Per-send replacement where offered | Replaces rather than merges stored context; next ordinary send keeps stored values |
| Invalid context | Native Android non-finite-context control | Rejected; previous valid context remains |
| Snapshot | Start wait, change host values | In-flight data/context do not change |
| Capture | `contact`, allow client/send capture | Descriptor present when capture succeeds; SDK UI is never present |
| Backend prohibition | `no-screenshot` | No image even with host enabling |
| Client prohibition | Web/Expo disable client capture and Apply | Per-send enabling cannot restore it |
| Per-send prohibition | Turn off request/allow capture for one send | No screenshot for that send |
| Protected Android | Enable Secure window | No image; data still accepted. Restore it afterward |
| Hostless native | Omit Activity/window where offered/API test | Data accepted without image/window readings |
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
| Backend file limits | Raise/lower advertised count/per-file/total allowances and send | Valid overrides replace fallback; SDK rejects excess after GET and server rechecks actual bytes |
| Zero limits | Set any allowance to zero, including with an empty file | Files rejected; JSON/text-only forms still work |
| Empty file parts | Submit an unselected file input/explicit empty file | Part is preserved/counts; no hidden filtering |
| Omitted file limits | Omit uploadLimits from a valid enabled GET; send files | Fallback of 10 files/3 MiB each/3 MiB total applies; failed/disabled GET never permits sending |
| Invalid file limits | Null/malformed/negative/unsafe values | Configuration fails, never silently restored |
| Structural bounds | Exceed text/part/raw-body transport cap | Error, never truncated or converted to diagnostics |
| Unreadable file | Remove/revoke source before send | Actionable failure, no false receipt; do not delete during ordinary in-flight work |
| Files plus screenshot | Attach a file with capture enabled | Screenshot ticket/upload stays separate; final metadata references it and original files stay multipart |
| Retry | Fail finalization, retain readable files, retry same ID | Original occurrence accepted once; no caller-file deletion |

Use the service's current file allowances (fixture defaults are documented in its guide) and synthetic files; the SDK opens no picker or permission prompt.

## Delivery, retry and lifecycle

| Case | Action | Expected result |
| --- | --- | --- |
| Failure | `fail-once`; send | Delivery error exposes the submission ID |
| Explicit retry | Retry failed original input/ID | One accepted record, same submission ID and retained first receipt |
| New occurrence | Fresh Send after success | New submission ID |
| Upload failure | `upload-fail` with capture | Send fails; no silent image removal or accepted record |
| Retry without image | Disable per-send capture; retry the same ID | Data can be accepted without screenshot |
| Cancellation | `wait`; Cancel | Owned work ends; host stays usable. It cannot retract already accepted data |
| Destroy | Destroy during wait, then try send | Old work released; retired client refuses sends; Connect creates another |
| Lost response/offline | Stop/restart endpoint around send | Visible failure; manual retry uses same ID. Restart clears fixture receipts |
| Rotation/background | Rotate or background during capture/send | No duplicate/invisible screen; app ownership determines cancellation |
| Accessibility | Large text, landscape, RTL, keyboard/screen reader | App controls remain usable; SDK adds no UI |

Retries fetch fresh settings and diagnostics. The host retains retry input; no SDK draft/queue persists. Preserve app error recovery when diagnostic reporting itself fails.

## Browser HTML paths

1. Submit the plain URL-encoded form with JavaScript disabled. The browser navigates to JSON; inspect `source: html`, string values, no SDK diagnostics/screenshot.
2. Repeat with multipart files. Verify original text/repeated fields and accepted attachment byteSize/hash. The fixture hashes/discards bytes; files are not JSON/base64 or screenshots.
3. Return to the app and submit the enhanced FormData form with JavaScript enabled. It stays on the host page; repeated `topic` names stay separate multipart parts (the server preview groups them into an array). Reserved `_relay_` fields are removed by the host before SDK send.
4. HTML re-submission is a new occurrence; it lacks an SDK retry ID. SDK imports remain SSR-safe, but sends need a browser.

## Automated checks

Run endpoint tests with:

```sh
node --test --test-concurrency=1 test-apps/server/server.test.mjs
```

Use each SDK guide for unit/package/native/browser checks and the platform consumer guide for its build. Run all of them serially. The Swift consumer's UI tests check SDK sends through the app-owned controls; Expo native flows use the installed Expo host; its guide gives the reusable iOS UI-runner command and prerequisites. Recorded passes and unavailable environments belong in [the verification record](../sdk/VALIDATION.md), not assumptions in this checklist.

## Recorded results

The [consumer verification matrix](README.md#verification) and [SDK record](../sdk/VALIDATION.md) contain the executed checks. Firefox could not launch on the recorded host before SDK assertions ran. The runner reports unavailable engines and exits nonzero instead of treating them as passed.
