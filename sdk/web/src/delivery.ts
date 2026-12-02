import { RelaySendError, type RelayDeliveryDetails } from "./errors";
import { utf8ByteSize } from "./payload";
import type { RelayOptions, RelayReceipt, RelaySubmission, Screenshot } from "./types";

const REQUEST_TIMEOUT_MS = 30_000;
const DELIVERY_BUDGET_MS = 75_000;
const MAX_ATTEMPTS = 4;
const INITIAL_BACKOFF_MS = 500;
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TERMINAL_CODES = new Set(["monthly_report_limit", "monthly_limit", "quota_exceeded", "workspace_read_only"]);

export class RelayTransportError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly details?: RelayDeliveryDetails) {
    super(message);
  }
}

export function describeScreenshot(image: Screenshot, submissionId: string) {
  if (image.blob.size > 8 * 1024 * 1024) throw new RelaySendError("screenshot-too-large", submissionId, "Screenshot exceeds 8 MiB. Retry with screenshot: false and the same submissionId.");
  return { mimeType: image.mimeType, width: image.width, height: image.height, byteSize: image.blob.size };
}

export function httpURL(value: string, base: boolean): string {
  const url = new URL(value);
  if (!/^https?:\/\//i.test(value) || !/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || url.href.includes("#") || (base && url.href.includes("?"))) {
    throw new TypeError("Relay requires an HTTP(S) URL without credentials, a fragment or a base query.");
  }
  return base ? url.href.replace(/\/+$/, "") : url.href;
}

async function responseJSON(response: Response, signal: AbortSignal): Promise<unknown> {
  const limit = 64 * 1024;
  const declared = response.headers?.get("Content-Length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > limit) {
    try { void response.body?.cancel().catch(() => {}); } catch {}
    throw new Error("Relay response exceeds 64 KiB.");
  }
  let text = "";
  if (response.body) {
    const reader = response.body.getReader();
    const cancel = () => { try { void reader.cancel().catch(() => {}); } catch {} };
    signal.addEventListener("abort", cancel, { once: true });
    const decoder = new TextDecoder();
    let size = 0;
    try {
      if (signal.aborted) { cancel(); throw new Error("Relay request cancelled."); }
      for (;;) {
        const { done, value } = await reader.read().catch(() => {
          throw new RelayTransportError("Relay response was interrupted.", true);
        });
        if (signal.aborted) throw new Error("Relay request cancelled.");
        if (done) break;
        size += value.byteLength;
        if (size > limit) { cancel(); throw new Error("Relay response exceeds 64 KiB."); }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally { signal.removeEventListener("abort", cancel); try { reader.releaseLock(); } catch {} }
  } else {
    text = await response.text().catch(() => {
      throw new RelayTransportError("Relay response was interrupted.", true);
    });
    if (utf8ByteSize(text) > limit) throw new Error("Relay response exceeds 64 KiB.");
  }
  return JSON.parse(text);
}

function retryAfterMs(value: string | null | undefined, now: number): number | undefined {
  const header = value?.trim();
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Math.min(Number(header) * 1_000, Number.MAX_SAFE_INTEGER);
  if (!/[a-z]{3}/i.test(header)) return undefined;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

async function responseError(response: Response, signal: AbortSignal): Promise<RelayTransportError> {
  const details: RelayDeliveryDetails = { status: response.status };
  const retryAfter = retryAfterMs(response.headers?.get("Retry-After"), Date.now());
  if (retryAfter !== undefined) details.retryAfterMs = retryAfter;

  const contentType = response.headers?.get("Content-Type") ?? "";
  if (/^application\/(?:json|[^;]+\+json)(?:\s*;|$)/i.test(contentType)) {
    const body = await responseJSON(response, signal).catch(() => undefined);
    if (body && typeof body === "object") {
      const { code, detail } = body as { code?: unknown; detail?: { code?: unknown } };
      const serverCode = code ?? detail?.code;
      if (typeof serverCode === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(serverCode)) details.serverCode = serverCode;
    }
  } else {
    try { void response.body?.cancel().catch(() => {}); } catch {}
  }

  const retryable = TRANSIENT_STATUSES.has(response.status) && !TERMINAL_CODES.has(details.serverCode ?? "");
  return new RelayTransportError("Relay request failed.", retryable, details);
}

export async function request(url: string, init: RequestInit, signal: AbortSignal, json = true, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    if (controller.signal.aborted) throw new Error("Relay request cancelled.");
    const response = await fetch(url, { ...init, signal: controller.signal, credentials: "omit", redirect: "error" }).catch(() => {
      throw new RelayTransportError("Relay network request failed.", true);
    });
    if (controller.signal.aborted) throw new Error("Relay request cancelled.");
    if (!response.ok) throw await responseError(response, controller.signal);
    if (!json) {
      try { void response.body?.cancel().catch(() => {}); } catch {}
      return undefined;
    }
    const result = await responseJSON(response, controller.signal);
    if (controller.signal.aborted) throw new Error("Relay request cancelled.");
    return result;
  } catch (error) {
    if (signal.aborted) throw new Error("Relay request cancelled.");
    // When a server status is known, keep its policy even if the error body stalled.
    if (controller.signal.aborted && !(error instanceof RelayTransportError && error.details)) {
      throw new RelayTransportError("Relay request timed out.", true);
    }
    throw error;
  } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("Relay request cancelled."));
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      if (signal.aborted) reject(new Error("Relay request cancelled."));
      else resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function requestWithRetry(url: string, init: RequestInit, signal: AbortSignal, deadline: number, {
  json = true, now = () => performance.now(), maxAttempts = MAX_ATTEMPTS,
}: { json?: boolean; now?: () => number; maxAttempts?: number } = {}): Promise<unknown> {
  let lastError: RelayTransportError | undefined;
  for (let attempt = 1; ; attempt++) {
    const remaining = Math.ceil(deadline - now());
    if (remaining <= 0) throw lastError ?? new RelayTransportError("Relay delivery budget expired.", true);
    try {
      return await request(url, init, signal, json, Math.min(remaining, REQUEST_TIMEOUT_MS));
    } catch (error) {
      if (signal.aborted || !(error instanceof RelayTransportError) || !error.retryable || attempt === maxAttempts) throw error;
      const jitter = Math.max(1, Math.ceil(Math.random() * INITIAL_BACKOFF_MS * 2 ** (attempt - 1)));
      const delay = (error.details?.retryAfterMs ?? 0) + jitter;
      if (delay >= deadline - now()) throw error;
      lastError = error;
      await waitForRetry(delay, signal);
    }
  }
}

export function createTransport(options: Pick<RelayOptions, "baseUrl" | "teamId" | "relayId" | "publishableKey">) {
  const { teamId, relayId, publishableKey } = options;
  if (typeof teamId !== "string" || !teamId.trim() || teamId === "." || teamId === ".." || typeof publishableKey !== "string" || !publishableKey || /[^\x21-\x7e]/.test(publishableKey)) {
    throw new TypeError("Relay requires a teamId and a visible-ASCII publishableKey.");
  }
  if (typeof relayId !== "string" || !relayId.trim() || relayId.length > 128 || relayId === "." || relayId === "..") throw new TypeError("relayId must be 1 to 128 characters and cannot equal '.' or '..'.");
  const baseUrl = options.baseUrl;
  if (baseUrl !== undefined && typeof baseUrl !== "string") throw new TypeError("baseUrl must be a string.");
  const base = httpURL(baseUrl === undefined ? "https://api.feedbackrelay.app" : baseUrl, true);
  const endpoint = `${base}/v1/sdk/teams/${encodeURIComponent(teamId)}/relays/${encodeURIComponent(relayId)}`;
  const post = async (url: string, data: unknown, signal: AbortSignal, deadline: number, multipart?: FormData): Promise<Record<string, unknown>> => {
    const json = JSON.stringify(data);
    if (utf8ByteSize(json) > 128 * 1024) throw new Error("Relay submission exceeds 128 KiB.");
    const headers: Record<string, string> = { "X-Relay-Key": publishableKey };
    if (multipart) multipart.append("_relay_metadata", json);
    else headers["Content-Type"] = "application/json";
    const result = await requestWithRetry(url, { method: "POST", headers, body: multipart ?? json }, signal, deadline);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid Relay response.");
    return result as Record<string, unknown>;
  };
  return {
    scope: { baseUrl: base, teamId, relayId, publishableKey },
    async submit(report: RelaySubmission, signal: AbortSignal, multipart?: FormData): Promise<RelayReceipt> {
      const deadline = performance.now() + DELIVERY_BUDGET_MS;
      const accepted = (body: Record<string, unknown>): RelayReceipt | undefined => {
        if (!("receipt" in body)) return undefined;
        const receipt = body.receipt as Partial<RelayReceipt> | null;
        if (!receipt || typeof receipt.id !== "string" || !receipt.id || receipt.submissionId !== report.submissionId || typeof receipt.receivedAt !== "string" || !Number.isFinite(Date.parse(receipt.receivedAt))) throw new Error("Invalid Relay receipt.");
        return { id: receipt.id, submissionId: receipt.submissionId, receivedAt: receipt.receivedAt };
      };
      const { screenshot: image, ...metadata } = report;
      if (multipart) delete metadata.data;
      let screenshot: { mimeType: "image/png"; width: number; height: number; byteSize: number } | undefined;
      let uploadId: string | undefined;
      if (image) {
        screenshot = describeScreenshot(image, report.submissionId);
        const ticket = await post(`${endpoint}/uploads`, { submissionId: report.submissionId, screenshot }, signal, deadline);
        const receipt = accepted(ticket); if (receipt) return receipt;
        if (typeof ticket.uploadId !== "string" || !ticket.uploadId || ticket.uploadId.length > 128 || typeof ticket.url !== "string" || typeof ticket.expiresAt !== "string" || !Number.isFinite(Date.parse(ticket.expiresAt)) || !ticket.fields || typeof ticket.fields !== "object" || Array.isArray(ticket.fields)) throw new Error("Invalid Relay upload ticket.");
        const multipart = new FormData();
        for (const [name, value] of Object.entries(ticket.fields)) {
          if (typeof value !== "string") throw new Error("Invalid Relay upload field.");
          multipart.append(name, value);
        }
        multipart.append("file", image.blob, `${report.submissionId}.png`);
        await requestWithRetry(httpURL(ticket.url, false), { method: "POST", body: multipart }, signal, deadline, { json: false });
        uploadId = ticket.uploadId;
      }
      const receipt = accepted(await post(endpoint, { ...metadata, ...(screenshot ? { screenshot, uploadId } : {}) }, signal, deadline, multipart));
      if (!receipt) throw new Error("Missing Relay receipt.");
      return receipt;
    },
  };
}
