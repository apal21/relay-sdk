# React Native agent guide

Read the host instructions and [README.md](README.md). Use the host's UI.

## Integrate

Use @feedbackrelay/react-native on RN >=0.86.3 <0.87, New Architecture and compatible React ^19.2.3. SDK minimums are iOS 15.1/API 24; hosts may require more. Install the archive, pods and rebuild. Expo needs a native build; Expo Go is unsupported.

`createRelayClient({appId,teamId,relayId,publishableKey,...})` returns immediately; `send(input, options?)` returns a receipt Promise. No singleton/startup call is needed. Web screens use a host relay.web.ts adapter importing @feedbackrelay/web, not native bindings or a WebView.

FormData accepts {uri,name?,type?} files. file:// works; some Android content:// providers cannot supply a usable length. On inspection failure, copy into host cache and send file://. Keep caller files readable/unchanged through send/retry; never delete them. A URI object outside FormData remains JSON. JavaScript uses the installed RN fetch and never reads image/file bytes or base64.

## Errors, objects and retry

With an existing client, keep retry state in its owner:

```ts
import { RelaySendError } from '@feedbackrelay/react-native';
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

AbortSignal cancels one send; destroy retires a client. Native screenshot files belong to the SDK and must be released after completion/cancellation. Do not retain them or delete user files.

The spec is src/NativeRelaySDK.ts, Codegen name RelaySDKSpec, native module `RelaySDK`. Edit shared Swift/Kotlin sources, then stage into native/; do not fork implementations. Run build, test, Codegen and pack. Bridge changes need both native builds from an archive without sibling source/symlinks, one platform at a time. Use README commands test:ios-bridge and test:android; Android provider fixtures belong only to the test APK. Check the host web adapter separately. Codegen alone is not device validation.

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
