# Local Relay test endpoint

A small Node-only fixture for SDK/HTML testing. It does not import the production backend, contact AWS or use a database. All state is bounded and in memory. Do not deploy it or use real user data.

## 1. Start it

With Node.js 26, from the repository root:

```sh
node test-apps/server/server.mjs
```

No package installation is needed. Leave this Terminal running; stop with Control+C. It listens only on localhost port 8787. Open [the JSON information page](http://127.0.0.1:8787/) or [health check](http://127.0.0.1:8787/health).

| Connection field | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787` (`localhost` also works) |
| Team ID | `local-team` |
| Publishable key | `pk_local_test` |
| Starting relay ID | `contact` |

These values are only for local testing. To change the port, run `RELAY_TEST_PORT=8788 node test-apps/server/server.mjs` and change app URLs/Android forwarding too.

## 2. Connect an app

Use a [platform guide](../README.md). Connect/Apply creates a client bound to the selected relay, canceling/releasing the previous one and clearing its retry state; settings load only when a send starts. Send uses GET then POST at `/v1/sdk/teams/local-team/relays/{relayId}`, with `X-Relay-Key`.

After starting an Android emulator:

```sh
"$ANDROID_HOME/platform-tools/adb" reverse tcp:8787 tcp:8787
```

Use the SDK location configured in Android Studio. Repeat after emulator restart; use `-s SERIAL` if needed. iOS simulators and desktop browsers reach loopback directly. Physical-device local access is outside these defaults.

The test apps allow local HTTP for development. Production services should use HTTPS. Browser CORS permits local web port 4174 and Expo Web port 8081.

## 3. Choose a fixture

[relays.json](relays.json) supplies static overrides. Default settings are version 2 with enablement/capture true and server-configured `uploadLimits`: 10 files, 3 MiB per file and 3 MiB combined. These are development fixture defaults, not SDK product quotas. The local raw multipart request cap is 4 MiB. If a valid enabled response omits uploadLimits, SDK fallback is the same 10 files/3 MiB per file and total. Invalid/failed/disabled settings stop sending.

| Relay ID | Expected result |
| --- | --- |
| `contact` | Accept data or diagnostic submissions |
| `diagnostic` | Another destination; the SDK detects data/diagnostic input |
| `no-screenshot` | Accept data; backend prohibits capture |
| `small-files` | Allow one file up to 16 bytes; reject larger file sets before upload |
| `uploads-disabled` | Disable file parts with zero upload limits |
| `disabled` | Fresh GET disables the send; no upload/final POST |
| `invalid-config` | Unsupported version; no capture/final POST |
| `fail-once` | First final attempt fails; explicit retry of the same ID succeeds |
| `wait` | Delays acceptance 30 seconds; use Cancel before it finishes |
| `upload-fail` | PNG upload fails; explicit retry without capture can succeed |

Any relay can accept JSON, diagnostics or multipart data; the input selects the format. Edit the file and save. The next send reads it; no refresh API or server restart is needed. Restore intentional changes after testing.

## 4. Inspect and reset

Open [submissions and recent requests](http://127.0.0.1:8787/_test/submissions) or use an app's read-server control. JSON contains:

```json
{
  "submissions": [
    {
      "relayId": "contact",
      "source": "sdk",
      "encoding": "multipart",
      "submission": {},
      "receipt": {},
      "attempts": 1
    }
  ],
  "requests": []
}
```

Actual entries contain the accepted metadata/receipt. `source` is `sdk` or `html`; `encoding` is `json`, `urlencoded` or `multipart`. Multipart text is previewed in `submission.data` (repeated names become arrays). Optional `submission.attachments` entries contain `{ field, name, mimeType, byteSize, sha256 }`, derived from actual file bytes. The preview groups received values for inspection; the request itself remains multipart. History records methods, paths and outcomes, not keys/image bodies. It is bounded to 100 recent records per collection. Screenshot PNG length/signature/header/dimensions are checked. Generic attachments are hashed, not interpreted as screenshots. All binary bytes are then discarded; no attachment/screenshot download or object storage exists.

Reset state and cancel waiting requests:

```sh
curl -X POST http://127.0.0.1:8787/_test/reset \
  -H 'X-Relay-Key: pk_local_test'
```

Restarting also clears state. Deduplication is temporary; this fixture does not implement production authorization, durable storage, full PNG decoding or abuse protection.

The fixture rechecks actual received count/size against its configured allowances and raw request cap; do not rely on SDK preflight for enforcement. `_relay_metadata` is separate JSON of at most 128 KiB and is not added to form data. SDK input fields starting `_relay_` fail; plain HTML uses `_relay_key`, with other reserved fields ignored or strictly parsed. Reuse the same submission ID only for retry; attached files are not screenshot ticket objects.

## 5. Test HTML and the endpoint

The static browser app includes URL-encoded and multipart forms that work with JavaScript disabled, with no SDK installation or script tag required for submission. This fixture implements the HTML route locally; a production service must separately implement the same contract. `_relay_key` supplies the key; repeated fields and file parts are preserved and responses are JSON only. No diagnostic collection or screenshot occurs on this path.

Follow [TESTING.md](../TESTING.md) for app cases. Stop other builds, then run the endpoint suite serially from the repository root:

```sh
node --test --test-concurrency=1 test-apps/server/server.test.mjs
```

The tests start temporary local listeners. They need no running endpoint, AWS credentials or database. A tool-restricted environment may ask for permission to open the local listener.
