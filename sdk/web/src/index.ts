import { captureViewport } from "./capture";
import { cloneContext, isPlainObject, prepareData } from "./data";
import { createTransport, describeScreenshot } from "./delivery";
import { RelaySendError } from "./errors";
import { snapshotDevice } from "./metadata";
import { utf8ByteSize } from "./payload";
import type { RelayClient, RelayContext, RelayErrorCode, RelayOptions, RelayReceipt, RelayReplayAttachment, RelayReplayLease, RelaySubmission, Screenshot, SendOptions } from "./types";

export { RelaySendError } from "./errors";
export type { JSONValue, RelayClient, RelayContext, RelayErrorCode, RelayOptions, RelayReceipt, RelayReplayProvider, SendOptions, UploadLimits } from "./types";

interface Operation { controller: AbortController; capture: AbortController }

function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function collectedJSON(report: RelaySubmission, multipart?: FormData): string {
  const { screenshot: image, ...metadata } = report;
  const submission = { ...metadata, ...(image ? { screenshot: describeScreenshot(image, report.submissionId) } : {}) };
  const json = JSON.stringify(submission);
  if (utf8ByteSize(json) > 128 * 1024) throw new TypeError("Relay submission exceeds 128 KiB. Reduce data or context.");
  const fields = multipart ? Array.from(multipart, ([name, value]) => typeof value === "string" ? { name, value }
    : { name, file: { name: value.name, mimeType: value.type, byteSize: value.size } }) : undefined;
  return `{"submission":${json}${fields ? `,"formData":${JSON.stringify(fields)}` : ""}}`;
}

function appIdentity(value: unknown): string {
  if (value !== undefined) {
    if (typeof value !== "string" || !value.trim() || value.length > 512) throw new TypeError("appId must be a nonempty string of at most 512 characters.");
    return value.trim();
  }
  try {
    if (typeof window !== "undefined") {
      const origin = new URL(window.location.origin).origin;
      if (origin !== "null") return origin;
    }
  } catch { /* App identity is best effort when the browser origin is unavailable. */ }
  return "unknown";
}

export function createRelayClient(options: RelayOptions): RelayClient {
  if (!options) throw new TypeError("Relay configuration is required.");
  const appId = appIdentity(options.appId);
  for (const key of ["appVersion", "appBuild"] as const) if (options[key] !== undefined && typeof options[key] !== "string") throw new TypeError(`${key} must be a string.`);
  if (options.screenshot !== undefined && typeof options.screenshot !== "boolean") throw new TypeError("screenshot must be boolean.");
  const app = { id: appId, ...(options.appVersion !== undefined ? { version: options.appVersion } : {}), ...(options.appBuild !== undefined ? { build: options.appBuild } : {}) };
  const transport = createTransport(options);
  const screenshotsEnabled = options.screenshot !== false;
  const limits = options.uploadLimits === undefined ? { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 } : options.uploadLimits;
  if (!limits || ![limits.maxFiles, limits.maxFileBytes, limits.maxTotalFileBytes].every(value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) throw new TypeError("uploadLimits requires three nonnegative safe integer limits.");
  const uploadLimits = { maxFiles: limits.maxFiles, maxFileBytes: limits.maxFileBytes, maxTotalFileBytes: limits.maxTotalFileBytes };
  if (options.privateSelectors !== undefined && !Array.isArray(options.privateSelectors)) throw new TypeError("privateSelectors must be an array of CSS selectors.");
  const privateSelectors = [...(options.privateSelectors ?? [])];
  if (!privateSelectors.every(selector => typeof selector === "string" && selector.trim())) throw new TypeError("privateSelectors must contain CSS selectors.");
  let context = cloneContext(options.context === undefined ? {} : options.context);
  const replay = options.replay;
  if (replay !== undefined && (!replay || typeof replay.attach !== "function" || typeof replay.clear !== "function" || typeof replay.destroy !== "function")) throw new TypeError("replay must be a replay recorder.");
  let replayAttachment: RelayReplayAttachment | undefined;
  try { replayAttachment = replay?.attach({ ...transport.scope, appId: app.id, privateSelectors, enabled: screenshotsEnabled }); } catch { /* Optional media must not prevent sending. */ }
  let destroyed = false;
  const operations = new Set<Operation>();
  let captureTail = Promise.resolve();

  async function capture(operation: Operation): Promise<Screenshot | undefined> {
    const previous = captureTail;
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    captureTail = previous.then(() => turn);
    const signal = operation.capture.signal;
    const deadline = performance.now() + 5_000;
    let cancelled!: () => void;
    const cancellation = new Promise<undefined>(resolve => { cancelled = () => resolve(undefined); });
    signal.addEventListener("abort", cancelled, { once: true });
    const timer = setTimeout(() => operation.capture.abort(), 5_000);
    try {
      if (signal.aborted || performance.now() >= deadline) return undefined;
      await Promise.race([previous, cancellation]);
      if (signal.aborted || performance.now() >= deadline) return undefined;
      return await Promise.race([captureViewport({ signal, privateSelectors }).catch(() => undefined), cancellation]);
    } finally {
      clearTimeout(timer); signal.removeEventListener("abort", cancelled); release();
    }
  }

  async function performSend(input: unknown, sendOptions: SendOptions = {}): Promise<RelayReceipt> {
    const defaultContext = context;
    const invokedAt = new Date().toISOString();
    let submissionId = uuid();
    let code: RelayErrorCode = "invalid-options";
    let operation: Operation | undefined;
    let external: AbortSignal | undefined;
    let cancel: (() => void) | undefined;
    let replayLease: RelayReplayLease | undefined;
    try {
      if (arguments.length > 2) throw new TypeError("send accepts data and optional send options only.");
      if (!sendOptions || typeof sendOptions !== "object" || Array.isArray(sendOptions)) throw new TypeError("Send options must be an object.");
      if (!isPlainObject(sendOptions) || Reflect.ownKeys(sendOptions).some(key => !["submissionId", "signal", "context", "screenshot", "onCollected"].includes(key as string))) throw new TypeError("Send options must be a plain object containing only submissionId, signal, context, screenshot or onCollected.");
      const requestedId = sendOptions.submissionId;
      if (requestedId !== undefined) {
        if (typeof requestedId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestedId)) throw new TypeError("submissionId must be a UUID.");
        submissionId = requestedId;
      }
      if (destroyed) throw new RelaySendError("destroyed", submissionId, "Relay client has been destroyed.");
      if (typeof window === "undefined" || typeof document === "undefined") throw new TypeError("Relay sends require a browser.");
      const screenshot = sendOptions.screenshot;
      if (screenshot !== undefined && typeof screenshot !== "boolean") throw new TypeError("screenshot must be boolean.");
      const onCollected = sendOptions.onCollected;
      if (onCollected !== undefined && typeof onCollected !== "function") throw new TypeError("onCollected must be a function.");
      const screenshotAllowed = screenshotsEnabled && screenshot !== false;
      external = sendOptions.signal;
      if (external !== undefined && (!external || typeof external.aborted !== "boolean" || typeof external.addEventListener !== "function" || typeof external.removeEventListener !== "function")) throw new TypeError("signal must be an AbortSignal.");
      if (operations.size >= 4) throw new RelaySendError("busy", submissionId, "Four Relay sends are already active. Try again after one finishes.");
      operation = { controller: new AbortController(), capture: new AbortController() }; operations.add(operation);
      const current = operation;
      cancel = () => { current.capture.abort(); current.controller.abort(); };
      if (external?.aborted) cancel(); else external?.addEventListener("abort", cancel, { once: true });
      const check = () => { if (current.controller.signal.aborted || destroyed) throw new RelaySendError("cancelled", submissionId, "Relay send cancelled. It may already have been accepted; retry with the same submissionId."); };
      check();
      code = "invalid-data";
      try { replayLease = replayAttachment?.freeze(submissionId, requestedId !== undefined, screenshotAllowed); } catch {}
      const suppliedContext = sendOptions.context;
      const sendContext = cloneContext(suppliedContext === undefined ? defaultContext : suppliedContext);
      const device = snapshotDevice();
      const prepared = prepareData(input);
      const data = prepared.data;
      const multipart = data instanceof FormData ? data : undefined;
      const report: RelaySubmission = {
        schemaVersion: 2, submissionId, invokedAt, kind: prepared.kind,
        ...(!(data instanceof FormData) ? { data } : {}),
        app: { ...app }, sdk: { name: "@feedbackrelay/web", version: "0.1.3", platform: "web" },
        device, context: sendContext,
      };
      if (utf8ByteSize(JSON.stringify(report)) > 128 * 1024) throw new TypeError("Relay submission exceeds 128 KiB. Reduce data or context.");
      check();
      if (prepared.fileSizes?.length) {
        const limits = uploadLimits;
        if (!limits.maxFiles || !limits.maxFileBytes || !limits.maxTotalFileBytes || prepared.fileSizes.length > limits.maxFiles || prepared.fileSizes.some(size => size > limits.maxFileBytes) || prepared.fileSizes.reduce((total, size) => total + size, 0) > limits.maxTotalFileBytes) {
          throw new RelaySendError("invalid-data", submissionId, "Files exceed this relay's upload limits. Use fewer or smaller files.");
        }
      }
      if (!replay && screenshotAllowed && document.body) {
        const screenshot = await capture(current); check();
        if (screenshot) report.screenshot = screenshot;
      }
      check();
      if (onCollected) {
        const json = collectedJSON(report, multipart);
        try { void Promise.resolve(onCollected(json, report.screenshot?.blob)).catch(() => {}); } catch {}
        check();
      }
      code = "delivery";
      const receipt = await transport.submit(report, current.controller.signal, multipart);
      check();
      try { replayLease?.accepted(receipt); } catch {}
      return receipt;
    } catch (error) {
      if (operation?.controller.signal.aborted || (destroyed && operation)) {
        try { replayLease?.cancel(); } catch {}
        throw new RelaySendError("cancelled", submissionId, "Relay send cancelled. It may already have been accepted; retry with the same submissionId.");
      }
      if (code === "invalid-data" || error instanceof RelaySendError && error.code === "invalid-data") {
        try { replayLease?.cancel(); } catch {}
      }
      if (error instanceof RelaySendError) throw error;
      throw new RelaySendError(code, submissionId, code === "invalid-data" || code === "invalid-options" ? (error instanceof TypeError ? error.message : "Invalid Relay submission.") : "Could not send to Relay. Retry with the same submissionId.");
    } finally {
      try { if (external && cancel) external.removeEventListener("abort", cancel); } catch {}
      if (operation) { operation.capture.abort(); operations.delete(operation); }
    }
  }

  return {
    send(...args: Parameters<RelayClient["send"]>) {
      const pending = performSend(...args);
      // Handle ignored failures while preserving the original await/catch result.
      void pending.catch(() => {});
      return pending;
    },
    setContext(value: RelayContext) {
      if (destroyed) throw new Error("Relay client has been destroyed.");
      const snapshot = cloneContext(value);
      if (destroyed) throw new Error("Relay client has been destroyed.");
      context = snapshot;
    },
    clearContext() { if (destroyed) throw new Error("Relay client has been destroyed."); context = {}; },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const operation of operations) { operation.capture.abort(); operation.controller.abort(); }
      context = {};
      try { replayAttachment?.detach(); } catch {}
    },
  };
}
