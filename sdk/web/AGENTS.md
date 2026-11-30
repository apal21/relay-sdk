# Web agent guide

Read the host instructions and [README.md](README.md). Keep the host's UI/framework.

## Integrate

Install the packed @feedbackrelay/web package. `createRelayClient` requires appId/teamId/relayId/publishableKey; optional settings include baseUrl, app release, context, screenshot restriction and private selectors. `send(input, options?)` returns a receipt Promise. Imports stay SSR-safe; sends need a browser.

Browser FormData/File/Blob uploads real files. Empty files count; never remove caller parts silently. Snapshot without mutating the form. Native HTML uses hidden _relay_key; enhanced forms remove reserved fields before SDK send. No script is required for plain HTML, which returns JSON and adds no SDK diagnostics/capture.

## Errors, objects and retry

With an existing client, keep retry state in its owner:

```ts
import { RelaySendError } from '@feedbackrelay/web';
let failed: { input: unknown; submissionId: string } | undefined;
async function report(input: unknown, submissionId?: string) {
  failed = undefined;
  try { return await relay.send(input, { submissionId }); }
  catch (error) {
    if (error instanceof RelaySendError) failed = { input, submissionId: error.submissionId };
    throw error;
  }
}
```

Call `report(caughtError)` inside existing error handling; catch reporting failure without replacing app recovery. Do not stringify errors. `report({ screen: 'Checkout' })` sends exact JSON; cycles are handled automatically. A manual Retry copies/checks failed, then calls `report(saved.input, saved.submissionId)` and handles its rejection. New occurrences omit the ID. Canceling cannot retract accepted data; the service must deduplicate IDs.

## Lifetime and changes

Use AbortSignal for one send and destroy for final cleanup. Preserve lazy DOM capture, password/private/iframe exclusions and the live page. data-relay-private/privateSelectors control masking; no screen sharing.

Edit src/index.ts, data.ts, payload.ts, delivery.ts, metadata.ts or capture.ts as appropriate. Keep types and README examples aligned. Run typecheck, unit and package checks; capture/transport changes also need serial browser checks from the README. Verify the installed archive and preserve third-party notices. Report unavailable browsers honestly.

## Contract and safety rules

- Bind `teamId`/`relayId` at creation. Use one client per destination, at most four active sends per client. When replacing a client, clear its owner's saved retry state.
- `send` preserves ordinary JSON. Errors, cycles and other non-JSON values get a size-limited diagnostic summary. Valid JSON over a byte/depth/node limit must fail, never silently truncate. No diagnostic flag, converter or extra send method.
- GET current settings, then POST to `/v1/sdk/teams/{teamId}/relays/{relayId}` with `X-Relay-Key`. Use the actual body type: JSON envelope is `application/json`; form data is multipart with a generated boundary. Each file part has its own MIME type.
- Preserve form order/repeats/binary. Reject caller `_relay_` names; append `_relay_metadata` JSON with `kind: data` and no `data` member. Captured screenshots use their separate `/uploads` flow.
- Apply valid backend uploadLimits after GET, before file reads/capture/upload. Omitted limits on a valid enabled response use 10 files/3 MiB each/total; backend values may raise/lower them. Any zero disables file parts. Null/malformed limits or a failed/disabled GET never authorize fallback sends.
- Keep the README's resource bounds: JSON/context 64 KiB each, metadata 128 KiB, diagnostics 32 KiB, multipart 1,000 caller parts/64 KiB names+text and screenshot 8 MiB/5-second capture budget. These are separate from file policy.
- Context replaces rather than merges and is copied per send. Cancel old-user work before clearing identity context. Global/backend capture restrictions win over per-send enabling.
- Only diagnostic summaries redact common credential keys. Exact JSON, context, fields/files and screenshots are not automatically redacted. Keep app error recovery separate from reporting failure.

The app owns all UI and file selection. Add no UI, automatic error interception, polling, gestures, queue, permissions or runtime dependency. Preserve required resources/notices. Licensing stays UNLICENSED; do not publish unless requested.
