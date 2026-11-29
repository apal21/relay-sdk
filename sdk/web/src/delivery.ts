import type { FeedbackDelivery, SubmissionHandler } from "./types";

export class ScreenshotTooLargeError extends Error {
  constructor() { super("Screenshot exceeds 8 MiB. Remove it and try again."); }
}

function httpURL(value: string, base: boolean): string {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || url.hash || (base && url.search)) {
    throw new TypeError("Feedback delivery requires an HTTP(S) URL without credentials, a fragment or a base query.");
  }
  return base ? url.href.replace(/\/+$/, "") : url.href;
}

function service(configuration: FeedbackDelivery) {
  if (!configuration || typeof configuration !== "object") throw new TypeError("Feedback requires delivery configuration.");
  const values = [configuration.baseUrl, configuration.projectId, configuration.triggerId, configuration.publishableKey];
  if (values.some(value => typeof value !== "string" || !value.trim())) throw new TypeError("Feedback delivery fields must be nonempty strings.");
  const [base, project, trigger, key] = values as [string, string, string, string];
  if (/[^\x21-\x7e]/.test(key)) throw new TypeError("Feedback publishableKey must contain visible ASCII characters.");
  const timeoutMs = configuration.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new TypeError("Feedback timeoutMs must be a positive timer-safe integer.");
  const endpoint = `${httpURL(base.trim(), true)}/v1/sdk/projects/${encodeURIComponent(project.trim())}/triggers/${encodeURIComponent(trigger.trim())}`;
  const request = async (url: string, init: RequestInit, signal: AbortSignal, readJSON = false): Promise<unknown> => {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("Feedback request timed out.")), timeoutMs);
    const checkAbort = () => { if (controller.signal.aborted) throw controller.signal.reason ?? new Error("Feedback submission cancelled."); };
    try {
      checkAbort();
      const response = await fetch(url, { ...init, signal: controller.signal, credentials: "omit", redirect: "error" });
      checkAbort();
      if (!response.ok) throw new Error("Feedback delivery failed.");
      let result: unknown;
      if (readJSON && init.method === "GET") {
        const text = await response.text();
        if (new TextEncoder().encode(text).byteLength > 16 * 1024) throw new Error("Feedback configuration exceeds 16 KiB.");
        result = JSON.parse(text);
      } else if (readJSON) result = await response.json();
      checkAbort();
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  };
  return { endpoint, key, request };
}

export function configurationLoader(configuration: FeedbackDelivery): (signal: AbortSignal) => Promise<unknown> {
  const { endpoint, key, request } = service(configuration);
  return signal => request(endpoint, { method: "GET", headers: { "X-Feedback-Key": key }, cache: "no-store" }, signal, true);
}

/** Uses only browser fetch/FormData. */
export function createDelivery(configuration: FeedbackDelivery): SubmissionHandler {
  const { endpoint, key, request: send } = service(configuration);
  return async (report, { signal }) => {
    const request = (url: string, init: RequestInit, readJSON = false) => send(url, init, signal, readJSON);
    const json = async (route: string, body: unknown): Promise<Record<string, unknown>> => {
      const result = await request(route ? `${endpoint}/${route}` : endpoint, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Feedback-Key": key }, body: JSON.stringify(body),
      }, true);
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid feedback response.");
      return result as Record<string, unknown>;
    };
    const accepted = (body: Record<string, unknown>): boolean => {
      if (!("receipt" in body)) return false;
      const receipt = body.receipt as Record<string, unknown> | null;
      if (!receipt || typeof receipt.eventId !== "string" || !receipt.eventId || receipt.reportId !== report.id || typeof receipt.receivedAt !== "string" || !receipt.receivedAt) {
        throw new Error("Invalid feedback receipt.");
      }
      return true;
    };
    const { screenshot: image, ...metadata } = report;
    let uploadId: string | undefined;
    let screenshot: { mimeType: "image/png"; width: number; height: number; byteSize: number } | undefined;
    if (image) {
      if (image.blob.size > 8 * 1024 * 1024) throw new ScreenshotTooLargeError();
      screenshot = { mimeType: image.mimeType, width: image.width, height: image.height, byteSize: image.blob.size };
      const ticket = await json("uploads", { reportId: report.id, screenshot });
      if (accepted(ticket)) return;
      if (typeof ticket.uploadId !== "string" || !ticket.uploadId || typeof ticket.url !== "string" || typeof ticket.expiresAt !== "string" || !ticket.fields || typeof ticket.fields !== "object" || Array.isArray(ticket.fields)) {
        throw new Error("Invalid feedback upload ticket.");
      }
      const multipart = new FormData();
      for (const [name, value] of Object.entries(ticket.fields)) {
        if (typeof value !== "string") throw new Error("Invalid feedback upload field.");
        multipart.append(name, value);
      }
      multipart.append("file", image.blob, `${report.id}.png`);
      await request(httpURL(ticket.url, false), { method: "POST", body: multipart });
      uploadId = ticket.uploadId;
    }
    const result = await json("", { ...metadata, ...(screenshot ? { screenshot, uploadId } : {}) });
    if (!accepted(result)) throw new Error("Missing feedback receipt.");
  };
}
