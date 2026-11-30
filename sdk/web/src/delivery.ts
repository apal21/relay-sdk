import { RelaySendError } from "./errors";
import { utf8ByteSize } from "./payload";
import type { RelayOptions, RelayReceipt, RelaySubmission, Screenshot } from "./types";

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
        const { done, value } = await reader.read();
        if (signal.aborted) throw new Error("Relay request cancelled.");
        if (done) break;
        size += value.byteLength;
        if (size > limit) { cancel(); throw new Error("Relay response exceeds 64 KiB."); }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally { signal.removeEventListener("abort", cancel); try { reader.releaseLock(); } catch {} }
  } else {
    text = await response.text();
    if (utf8ByteSize(text) > limit) throw new Error("Relay response exceeds 64 KiB.");
  }
  return JSON.parse(text);
}

export async function request(url: string, init: RequestInit, signal: AbortSignal, json = true): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 30_000);
  try {
    if (controller.signal.aborted) throw new Error("Relay request cancelled.");
    const response = await fetch(url, { ...init, signal: controller.signal, credentials: "omit", redirect: "error" });
    if (controller.signal.aborted) throw new Error("Relay request cancelled.");
    if (!response.ok || !json) {
      try { void response.body?.cancel().catch(() => {}); } catch {}
      if (!response.ok) throw new Error("Relay request failed.");
      return undefined;
    }
    const result = await responseJSON(response, controller.signal);
    if (controller.signal.aborted) throw new Error("Relay request cancelled.");
    return result;
  } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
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
  const post = async (url: string, data: unknown, signal: AbortSignal, multipart?: FormData): Promise<Record<string, unknown>> => {
    const json = JSON.stringify(data);
    if (utf8ByteSize(json) > 128 * 1024) throw new Error("Relay submission exceeds 128 KiB.");
    const headers: Record<string, string> = { "X-Relay-Key": publishableKey };
    if (multipart) multipart.append("_relay_metadata", json);
    else headers["Content-Type"] = "application/json";
    const result = await request(url, { method: "POST", headers, body: multipart ?? json }, signal);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid Relay response.");
    return result as Record<string, unknown>;
  };
  return {
    scope: { baseUrl: base, teamId, relayId, publishableKey },
    async submit(report: RelaySubmission, signal: AbortSignal, multipart?: FormData): Promise<RelayReceipt> {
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
        const ticket = await post(`${endpoint}/uploads`, { submissionId: report.submissionId, screenshot }, signal);
        const receipt = accepted(ticket); if (receipt) return receipt;
        if (typeof ticket.uploadId !== "string" || !ticket.uploadId || ticket.uploadId.length > 128 || typeof ticket.url !== "string" || typeof ticket.expiresAt !== "string" || !Number.isFinite(Date.parse(ticket.expiresAt)) || !ticket.fields || typeof ticket.fields !== "object" || Array.isArray(ticket.fields)) throw new Error("Invalid Relay upload ticket.");
        const multipart = new FormData();
        for (const [name, value] of Object.entries(ticket.fields)) {
          if (typeof value !== "string") throw new Error("Invalid Relay upload field.");
          multipart.append(name, value);
        }
        multipart.append("file", image.blob, `${report.submissionId}.png`);
        await request(httpURL(ticket.url, false), { method: "POST", body: multipart }, signal, false);
        uploadId = ticket.uploadId;
      }
      const receipt = accepted(await post(endpoint, { ...metadata, ...(screenshot ? { screenshot, uploadId } : {}) }, signal, multipart));
      if (!receipt) throw new Error("Missing Relay receipt.");
      return receipt;
    },
  };
}
