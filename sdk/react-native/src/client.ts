import { cloneContext, prepareData, type PreparedData } from './data';
import { deliver, httpURL, screenshotDescriptor, TransportError, type Envelope, type Snapshot } from './delivery';
import { RelaySendError } from './errors';
import { utf8ByteSize } from './payload';
import type { RelayClient, RelayConfiguration, RelayContext, RelayErrorCode, RelayReceipt, RelayReplayAttachment, RelayReplayLease, RelaySendOptions, UploadLimits } from './types';

export interface NativeBridge {
  getAppId(): string;
  createId(): string;
  collect(optionsJson: string): Promise<string>;
  inspectFiles(optionsJson: string): Promise<string>;
  capture(optionsJson: string): Promise<string>;
  release(operationId: string): Promise<void>;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function nonempty(value: unknown, name: string): string {
  const maximum = name === 'relayId' ? 128 : 512;
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new TypeError(`${name} must be a nonempty string of at most ${maximum} characters.`);
  const trimmed = value.trim();
  if ((name === 'teamId' || name === 'relayId') && (trimmed === '.' || trimmed === '..')) throw new TypeError(`${name} cannot be a URL dot segment.`);
  return trimmed;
}
function nativeAppId(native: NativeBridge): string {
  try { return nonempty(native.getAppId(), 'appId'); }
  catch { return 'unknown'; }
}

/** Native only collects diagnostics and private PNG files; JavaScript owns delivery. */
export function createClient(native: NativeBridge | null, configuration: RelayConfiguration): RelayClient {
  if (!native) throw new TypeError('RelaySDK native module is unavailable. Rebuild the native app; Expo Go is unsupported.');
  if (!configuration || typeof configuration !== 'object') throw new TypeError('Relay configuration is required.');
  const suppliedAppId = configuration.appId;
  const appId = suppliedAppId === undefined ? nativeAppId(native) : nonempty(suppliedAppId, 'appId');
  const teamId = nonempty(configuration.teamId, 'teamId');
  const relayId = nonempty(configuration.relayId, 'relayId');
  const key = nonempty(configuration.publishableKey, 'publishableKey');
  if (/[^\x21-\x7e]/.test(key)) throw new TypeError('publishableKey must contain visible ASCII characters.');
  const suppliedBaseUrl = configuration.baseUrl;
  if (suppliedBaseUrl !== undefined && typeof suppliedBaseUrl !== 'string') throw new TypeError('baseUrl must be a string.');
  const baseUrl = httpURL(suppliedBaseUrl ?? 'https://api.feedbackrelay.app', true);
  const endpoint = `${baseUrl}/v1/sdk/teams/${encodeURIComponent(teamId)}/relays/${encodeURIComponent(relayId)}`;
  const identity: Record<string, string> = { appId };
  for (const field of ['appVersion', 'appBuild'] as const) {
    const value = configuration[field];
    if (value !== undefined) identity[field] = nonempty(value, field);
  }
  const suppliedScreenshot = configuration.screenshot;
  const screenshotsAllowed = suppliedScreenshot === undefined ? true : suppliedScreenshot;
  if (typeof screenshotsAllowed !== 'boolean') throw new TypeError('screenshot must be boolean.');
  const suppliedContext = configuration.context;
  let context: RelayContext = suppliedContext === undefined ? {} : cloneContext(suppliedContext);
  const suppliedLimits = configuration.uploadLimits;
  let uploadLimits: UploadLimits = { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 };
  if (suppliedLimits !== undefined) {
    if (!suppliedLimits || typeof suppliedLimits !== 'object') throw new TypeError('uploadLimits must be an object.');
    uploadLimits = { maxFiles: suppliedLimits.maxFiles, maxFileBytes: suppliedLimits.maxFileBytes, maxTotalFileBytes: suppliedLimits.maxTotalFileBytes };
    if (Object.values(uploadLimits).some(value => !Number.isSafeInteger(value) || value < 0)) throw new TypeError('uploadLimits requires nonnegative safe integers for maxFiles, maxFileBytes and maxTotalFileBytes.');
  }
  const replay = configuration.replay;
  if (replay !== undefined && (!replay || typeof replay.attach !== 'function')) throw new TypeError('replay must be a Relay replay recorder.');
  let replayAttachment: RelayReplayAttachment | undefined;
  try { replayAttachment = replay?.attach({ baseUrl, teamId, relayId, appId, publishableKey: key, enabled: screenshotsAllowed }); }
  catch { /* Optional media must not prevent event delivery. */ }
  let destroyed = false;
  const active = new Map<string, AbortController>();
  const delivering = new Set<string>();
  const release = (operationId: string) => {
    try { void native.release(operationId).catch(() => {}); } catch { /* Runtime invalidation owns native cleanup. */ }
  };

  async function performSend(input: unknown, options: RelaySendOptions = {}): Promise<RelayReceipt> {
    const defaultContext = context;
    const invokedAt = new Date().toISOString();
    let submissionId: string;
    try { submissionId = native!.createId(); }
    catch (error) {
      let providedId: unknown;
      try { providedId = options?.submissionId; } catch { /* Keep the original bridge failure. */ }
      if (typeof providedId === 'string' && uuid.test(providedId)) throw new RelaySendError('delivery', providedId, 'Could not start Relay submission. Retry when the native module is available.');
      throw error;
    }
    const fail = (code: RelayErrorCode, message: string): never => { throw new RelaySendError(code, submissionId, message); };
    let signal: AbortSignal | undefined;
    let screenshot: boolean;
    let onCollected: RelaySendOptions['onCollected'];
    let isRetry = false;
    let wasAborted = false;
    try {
      if (arguments.length > 2 || !options || typeof options !== 'object') throw new TypeError();
      const prototype = Object.getPrototypeOf(options);
      if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(options).some(key => typeof key !== 'string' || !['submissionId', 'signal', 'context', 'screenshot', 'onCollected'].includes(key))) throw new TypeError();
      const providedId = options.submissionId;
      if (providedId !== undefined) {
        if (typeof providedId !== 'string' || !uuid.test(providedId)) throw new TypeError();
        submissionId = providedId;
        isRetry = true;
      }
      signal = options.signal;
      if (signal !== undefined) {
        wasAborted = signal.aborted;
        if (typeof wasAborted !== 'boolean' || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') throw new TypeError();
      }
      const suppliedScreenshot = options.screenshot;
      screenshot = suppliedScreenshot === undefined ? true : suppliedScreenshot;
      if (typeof screenshot !== 'boolean') throw new TypeError();
      onCollected = options.onCollected;
      if (onCollected !== undefined && typeof onCollected !== 'function') throw new TypeError();
    } catch { return fail('invalid-options', 'Check submissionId, signal, screenshot and onCollected options.'); }
    if (destroyed) return fail('destroyed', 'Relay client has been destroyed.');
    if (wasAborted) return fail('cancelled', 'Relay submission was cancelled.');
    if (active.size >= 4) return fail('busy', 'Four Relay submissions are already in progress. Try again after one finishes.');
    let operationId: string;
    try { operationId = native!.createId(); }
    catch { return fail('delivery', 'Could not start Relay submission. Retry with the same submissionId.'); }
    const controller = new AbortController();
    active.set(operationId, controller);
    let replayLease: RelayReplayLease | undefined;
    const abort = () => { try { controller.abort(); } catch { /* Still release native resources. */ } try { replayLease?.cancel(); } catch {} if (!delivering.has(operationId)) release(operationId); };
    let nativeStarted = false;
    const check = () => {
      if (controller.signal.aborted) fail('cancelled', 'Relay submission was cancelled.');
      if (destroyed) fail('destroyed', 'Relay client has been destroyed.');
    };
    try {
      try {
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
      } catch { return fail('invalid-options', 'signal must support abort listeners.'); }
      check();
      try { replayLease = replayAttachment?.freeze(submissionId, isRetry, screenshotsAllowed && screenshot); } catch { /* Replay is best effort. */ }
      let localContext: RelayContext;
      try {
        const suppliedContext = options.context;
        localContext = cloneContext(suppliedContext === undefined ? defaultContext : suppliedContext);
      } catch (error) { return fail('invalid-data', error instanceof TypeError ? error.message : 'Could not prepare Relay context.'); }
      check();
      let prepared: PreparedData;
      try { prepared = prepareData(input); }
      catch (error) { return fail('invalid-data', error instanceof TypeError ? error.message : 'Could not prepare Relay data.'); }
      check();
      const attachmentURIs = prepared.parts?.flatMap(([, value]) => typeof value === 'string' ? [] : [value.uri]) ?? [];
      let attachmentSizes: number[] | undefined;
      let snapshot: Snapshot = { app: { id: appId, ...(identity.appVersion ? { version: identity.appVersion } : {}), ...(identity.appBuild ? { build: identity.appBuild } : {}) }, device: {} };
      try {
        nativeStarted = true;
        const collected = JSON.parse(await native!.collect(JSON.stringify({ operationId, ...identity }))) as Snapshot;
        if (collected.app?.id === appId && collected.device && typeof collected.device === 'object' && !Array.isArray(collected.device)) snapshot = { app: collected.app, device: collected.device };
      } catch { /* Diagnostics are best effort; supplied data can still be sent. */ }
      check();
      if (attachmentURIs.length) {
        const limits = uploadLimits;
        if (!limits.maxFiles || !limits.maxFileBytes || !limits.maxTotalFileBytes) return fail('invalid-data', 'File uploads are disabled for this relay.');
        if (attachmentURIs.length > limits.maxFiles) return fail('invalid-data', 'The form contains more files than this relay allows.');
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = JSON.parse(await Promise.race([
            native!.inspectFiles(JSON.stringify({ operationId, attachmentURIs, uploadLimits: limits })),
            new Promise<string>((_resolve, reject) => { timer = setTimeout(() => { release(operationId); reject(new Error('File metadata timed out.')); }, 5000); }),
          ])) as { attachments?: number[] };
          const sizes = result.attachments;
          if (!Array.isArray(sizes) || sizes.length !== attachmentURIs.length || sizes.some(size => !Number.isSafeInteger(size) || size < 0 || size > limits.maxFileBytes) || sizes.reduce((sum, size) => sum + size, 0) > limits.maxTotalFileBytes) throw new Error('Invalid attachment sizes.');
          attachmentSizes = sizes;
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'E_BUSY') return fail('busy', 'Native file processing is busy. Try again after the current work finishes.');
          return fail('invalid-data', 'Files must be readable, have a known size and fit this relay’s upload limits. Copy unavailable files into your app cache, then retry.');
        }
        finally { clearTimeout(timer); }
        check();
      }
      if (!replay && screenshotsAllowed && screenshot) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const captured = await Promise.race([
            native!.capture(JSON.stringify({ operationId, captureDeadline: Date.now() + 5000 })),
            new Promise<string>(resolve => { timer = setTimeout(() => { release(operationId); resolve('null'); }, 5000); }),
          ]);
          snapshot.screenshot = JSON.parse(captured) ?? undefined;
        } catch { /* Capture failure produces a submission without an image. */ }
        finally { clearTimeout(timer); }
      }
      check();
      const envelope: Envelope = {
        schemaVersion: 2, submissionId, invokedAt, kind: prepared.kind, ...(prepared.parts ? {} : { data: prepared.data! }),
        app: snapshot.app, sdk: { name: 'relay-react-native', version: '0.1.4', platform: 'react-native' },
        device: snapshot.device, context: localContext,
      };
      if (utf8ByteSize(JSON.stringify(envelope)) > 128 * 1024) return fail('invalid-data', 'Combined Relay data, context and diagnostics exceed 128 KiB.');
      if (onCollected) {
        const descriptor = screenshotDescriptor(snapshot.screenshot);
        const submission = { ...envelope, ...(descriptor ? { screenshot: descriptor } : {}) };
        if (utf8ByteSize(JSON.stringify(submission)) > 128 * 1024) return fail('invalid-data', 'Combined Relay data, context and diagnostics exceed 128 KiB.');
        let fileIndex = 0;
        const json = JSON.stringify({ submission, ...(prepared.parts ? { formData: prepared.parts.map(([name, value]) => typeof value === 'string'
          ? { name, value } : { name, file: { name: value.name, mimeType: value.type, byteSize: attachmentSizes![fileIndex++]! } }) } : {}) });
        try { void Promise.resolve(onCollected(json, descriptor ? snapshot.screenshot?.uri : undefined)).catch(() => {}); } catch { /* Local inspection must not affect delivery. */ }
        check();
      }
      delivering.add(operationId);
      const receipt = await deliver(endpoint, key, envelope, snapshot.screenshot, controller.signal, prepared.parts, attachmentSizes);
      check();
      try { replayLease?.accepted(receipt); } catch { /* The accepted event does not depend on replay delivery. */ }
      return receipt;
    } catch (error) {
      if (controller.signal.aborted || destroyed || error instanceof RelaySendError && error.code === 'invalid-data') { try { replayLease?.cancel(); } catch {} }
      check();
      if (error instanceof RelaySendError) throw error;
      if (error instanceof TransportError) return fail(error.code, error.message);
      return fail('delivery', 'Could not submit to Relay. Retry with the same submissionId.');
    } finally {
      try { signal?.removeEventListener('abort', abort); } catch { /* A broken signal must not block native cleanup. */ }
      if (nativeStarted) release(operationId);
      delivering.delete(operationId);
      active.delete(operationId);
    }
  }
  return {
    send(...args: Parameters<RelayClient['send']>) {
      const pending = performSend(...args);
      void pending.catch(() => {});
      return pending;
    },
    setContext(value) {
      if (destroyed) throw new Error('Relay client has been destroyed.');
      const snapshot = cloneContext(value);
      if (destroyed) throw new Error('Relay client has been destroyed.');
      context = snapshot;
    },
    clearContext() { if (!destroyed) context = {}; },
    destroy() {
      if (destroyed) return;
      destroyed = true; context = {};
      try { replayAttachment?.detach(); } catch { /* Recorder cleanup cannot block client shutdown. */ }
      for (const [id, controller] of active) { try { controller.abort(); } catch { /* Continue releasing other operations. */ } if (!delivering.has(id)) release(id); }
    },
  };
}
