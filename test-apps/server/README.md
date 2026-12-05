# Local Relay test endpoint

A Node-only fixture for SDK/HTML testing. It does not import the production backend, contact AWS or use a database. State is bounded and in memory. Do not deploy it or use real user data.

## Start

With Node.js 26, from the repository root:

```sh
node test-apps/server/server.mjs
```

No package installation is needed. Leave this Terminal running; stop with Control+C. The server listens only on loopback port 8787. Open the [information page](http://127.0.0.1:8787/) or [health check](http://127.0.0.1:8787/health).

| Connection field | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787` (`localhost` also works) |
| Team ID | `local-team` |
| Publishable key | `pk_local_test` |
| Starting relay ID | `contact` |

To change the port, use `RELAY_TEST_PORT=8788 node test-apps/server/server.mjs` and update the app URLs/Android forwarding. Android emulators need `adb reverse tcp:8787 tcp:8787`; use `http://127.0.0.1:8787`. iOS Simulator and local browsers can use localhost directly. Physical-device access is outside these defaults.

Test apps allow local HTTP for development. Browser CORS permits local web port 4174 and Expo Web port 8081. Production services should use HTTPS.

## Local options and fixture policies

SDK sends do not fetch settings. There is no SDK configuration GET endpoint; `GET` on a relay submission URL returns 405. Screenshot permission, replay options and SDK file-limit overrides are local client options.

[relays.json](relays.json) controls independent server enforcement. Defaults allow submissions/PNG tickets and at most 10 file parts, 3 MiB per file, 3 MiB combined. The raw multipart request cap is 4 MiB. These server checks still apply when an SDK has different local allowances. Overrides are flat fields such as `enabled`, `screenshotEnabled` and `uploadLimits`, not SDK configuration responses.

| Relay ID | Expected result |
| --- | --- |
| `contact` | Accept data or automatic diagnostics |
| `diagnostic` | Another destination; input selects data/diagnostic format |
| `no-screenshot` | Accept events; reject PNG tickets/finalization |
| `small-files` | Accept one caller file up to 16 bytes; reject larger file sets |
| `uploads-disabled` | Reject all caller file parts, including empty files |
| `disabled` | Reject submission/replay requests with 403 |
| `fail-once` | First final event attempt fails; explicit retry of the same ID succeeds |
| `wait` | Delay event acceptance 30 seconds; Cancel can abort before acceptance |
| `upload-fail` | Reject PNG storage upload with 503 |
| `upload-disconnect-once` | Disconnect a reused storage connection once per ticket before reading its body; accept fresh connections normally |
| `replay-upload-fail` | Accept the event, then reject replay storage upload with 503 |
| `replay-complete-fail` | Accept the event/upload, then reject replay completion with 503 |

Edit the file and save; the next request reads it. There is no refresh operation. Restore intentional changes after testing. Server enablement and limits do not authorize local recording.

The disconnect relay tests file streaming over a reused connection. A previous request must have completed on that same socket; a fresh upload connection receives no injected fault. With `Expect: 100-continue`, the disconnect occurs before the server approves sending the body. The replacement connection can then deliver the unchanged binary data. Request history records the injected fault as `status: disconnected` with an `expectContinue` flag. The Expo Android replay runner warms the connection first and checks one fault plus one complete upload per video; see its [focused replay command](../expo/README.md#8-repeat-automated-checks).

## Event submission and PNG

`POST /v1/sdk/teams/{teamId}/relays/{relayId}` accepts a version-2 SDK JSON envelope, SDK multipart fields/files plus `_relay_metadata`, or ordinary HTML fields with `_relay_key`. SDK requests authenticate through `X-Relay-Key`. IDs are decoded once from URL path components.

Responses keep the existing `{ "receipt": { "id", "submissionId", "receivedAt" } }` shape. The first accepted event is immutable; explicit retries return its receipt. Reusing its ID under another relay returns 409. Replay does not add fields to or modify this event envelope/receipt.

The existing PNG flow remains available for non-replay clients: request a JSON ticket at the relay's `/uploads` route, POST its exact fields plus an `image/png` file to the returned URL without the relay key, then finalize the event using its descriptor/upload ID. The fixture checks PNG length, signature, IHDR length and dimensions. It does not decode the whole PNG. An SDK's optional-media failure policy is separate from these HTTP failure fixtures.

Successful media uploads add a `sha256` hash to their inspection request record. Tests can compare the received bytes with a local PNG without retaining image bytes on the server. This inspection data is separate from the SDK receipt.

The server rechecks actual caller file count/size and the raw request cap. `_relay_metadata` is separate JSON of at most 128 KiB; caller fields starting `_relay_` fail on SDK multipart. Plain HTML uses `_relay_key`; other reserved fields are ignored or strictly parsed. Repeated fields remain strings/arrays in the inspection preview. Files are hashed from their actual binary bytes, not embedded in JSON.

## Post-receipt replay protocol

Only an already accepted SDK event can receive replay. Plain HTML does not record replay. The relay key and team/relay/submission binding are checked again; unknown events return 404 and another relay's event returns 409.

After accepting the event, create/read its replay state:

```http
POST /v1/sdk/teams/local-team/relays/contact/replays
Content-Type: application/json
X-Relay-Key: pk_local_test
```

```json
{
  "protocolVersion": 1,
  "submissionId": "019a0000-0000-7000-8000-000000000001",
  "video": {
    "mimeType": "video/mp4",
    "byteSize": 500000,
    "width": 360,
    "height": 640,
    "durationMs": 10000,
    "startedBeforeEventMs": 10000,
    "endedBeforeEventMs": 0
  }
}
```

Descriptors require a positive byte size up to 2 MiB, positive dimensions no greater than 720, and positive duration no greater than 10,000 ms. Offsets are whole milliseconds within the preceding 10 seconds; their difference must match duration within 1 ms for integer rounding. The actual container duration must still be no greater than 10,000 ms. There are no gestures, manifests or configurable history durations.

Alternatively send `{ "protocolVersion": 1, "submissionId": "…", "omitted": "no-history" }`, using the real event UUID and a reason of 1–64 printable ASCII characters that is not all spaces.

A pending response is:

```json
{
  "id": "issued-replay-id",
  "status": "pending",
  "upload": {
    "url": "http://127.0.0.1:8787/_test/uploads/issued-replay-id",
    "fields": { "key": "issued-replay-id" }
  }
}
```

POST those exact fields plus one `video/mp4` binary `file` part to the returned URL. Do not include `X-Relay-Key`. The fixture verifies MP4 box bounds, a single silent H.264 video track, AVC parameter sets/NAL structure, container dimensions and available timing. Both regular and fragmented MP4 timing are supported. This is bounded structural verification, not full video decoding.

Then POST an empty JSON object `{}` with JSON Content-Type and the relay key to `/v1/sdk/teams/local-team/relays/contact/replays/{id}/complete`. Successful completion returns `{ "id": "…", "status": "ready" }`. Completing before a verified upload returns 400.

The replay protocol recognizes `pending`, `ready`, `omitted`, `failed` and `expired`. This fixture currently creates only `pending`, `ready` and `omitted`; expiry is an omitted record with reason `expired`, and its upload/completion failure fixtures leave the record pending. SDKs accept a compatible service's terminal `failed` and `expired` responses too.

There is one replay record per accepted event. Repeating the same descriptor returns its pending record/ticket; changing it while pending returns 409. Ready/omitted records remain terminal and return their original state. Posting an omission cannot erase a pending upload or ready video. Binary bytes are immutable after their first verified upload.

Upload tickets expire after two minutes and can be renewed by repeating the same descriptor, without changing replay identity/history. A pending replay expires after five minutes and becomes `omitted` with reason `expired`; renewal does not extend that deadline. Cleanup runs on incoming requests. Replay failure does not remove or alter the accepted event. If no replay request arrives, no replay record exists. Best-effort media requests can fail before the service records a reason, so no row means unknown/unattached. Media/completion failure retains the client's original clip for explicit retry until its original 60-second lease expires; that is separate from this server's pending-record deadline.

## Inspect and reset

For optional remote debugging, open [submissions and recent requests](http://127.0.0.1:8787/_test/submissions) directly. Test apps do not fetch this response; their latest-five collected-data views come from the SDK observer before HTTP delivery. The response has `submissions`, `replays` and `requests` arrays. Accepted submissions include source (`sdk`/`html`), encoding, metadata, receipt and attempt count. Multipart attachment previews contain field/name/MIME/byte size/SHA-256. Replay entries show identity, state, descriptor, optional omission reason and verified SHA-256.

Each collection holds at most 100 records. History stores methods, paths and outcomes, never keys or binary bodies. Binary bytes are discarded after verification/hashing; the fixture provides no media download or video playback route. Test-app video playback uses the recorder's offline local preview API, not this endpoint. Restarting clears everything. Deduplication is temporary; this is not durable storage or production authorization/abuse protection.

Reset state and cancel waiting requests:

```sh
curl -X POST http://127.0.0.1:8787/_test/reset \
  -H 'X-Relay-Key: pk_local_test'
```

## Tests

The static browser app includes native URL-encoded and multipart HTML forms. They need no SDK, JavaScript or script tag; responses display JSON. SDK diagnostics/screenshots/replay are absent on this path.

Follow [TESTING.md](../TESTING.md) for app cases. When no other verification is running, run the endpoint suite serially from the repository root:

```sh
node --test --test-concurrency=1 test-apps/server/server.test.mjs
```

All 64 HTTP cases passed, including reused-connection faults with and without `100 Continue`, byte-preserving recovery and the fresh-connection guard. The published npm `0.1.1` Android consumer also completed two real MP4 uploads through this fault path while passing all seven UI groups. Earlier local-patch results and exact media evidence remain in [the verification record](../../sdk/VALIDATION.md).

Tests start temporary loopback listeners and need no running endpoint, AWS credentials or database. A restricted tool environment may require permission to open a local listener.
