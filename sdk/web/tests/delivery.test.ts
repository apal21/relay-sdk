import { afterEach, describe, expect, it, vi } from "vitest";
import { configurationLoader, createDelivery, ScreenshotTooLargeError } from "../src/delivery";
import { createFeedback } from "../src/index";
import type { FeedbackDelivery, FeedbackReport } from "../src/types";

const configuration: FeedbackDelivery = { baseUrl: "https://api.example.test/", projectId: "project", triggerId: "form", publishableKey: "pk_example" };
const report = (): FeedbackReport => ({
  type: "form",
  id: "c546c5e0-8145-44a9-80e6-cd3c25aebbe3", invokedAt: "2026-11-28T00:00:00Z", trigger: "code", message: "Broken button",
  app: { id: "example.app" }, sdk: { name: "@feedback-sdk/web", version: "0.1.0", platform: "web" },
  device: { viewport: { width: 200, height: 100, scale: 1, orientation: "landscape" } }, context: { userId: "synthetic" },
});
const receipt = (id = report().id) => ({ receipt: { eventId: "event-1", reportId: id, receivedAt: "2026-11-28T00:01:00Z" } });
const ticket = { uploadId: "upload-1", url: "https://bucket.example.test/", fields: { key: "object.png", policy: "signed-policy" }, expiresAt: "2026-11-28T00:10:00Z" };
const response = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const signal = () => new AbortController().signal;
const withImage = (): FeedbackReport => ({ ...report(), screenshot: { blob: new Blob(["png"], { type: "image/png" }), mimeType: "image/png", width: 200, height: 100, byteSize: 3 } });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("built-in delivery", () => {
  it("rejects oversized or invalid configuration JSON", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(" ".repeat(16 * 1024 + 1))).mockResolvedValueOnce(new Response("not JSON"));
    vi.stubGlobal("fetch", fetcher);
    const load = configurationLoader(configuration);
    await expect(load(signal())).rejects.toThrow(/16 KiB/);
    await expect(load(signal())).rejects.toThrow();
  });

  it("configuration timeouts cover the response body and cancel owned work", async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal;
      return { ok: true, text: () => new Promise((_resolve, reject) => {
        requestSignal!.addEventListener("abort", () => reject(requestSignal!.reason), { once: true });
      }) } as Response;
    }));
    const controller = new AbortController();
    const pending = configurationLoader({ ...configuration, timeoutMs: 20 })(controller.signal);
    const rejected = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(20); await rejected;
    expect(requestSignal?.aborted).toBe(true); expect(controller.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("requires exactly one delivery mode and validates configuration before networking", () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    expect(() => createFeedback({ appId: "app" } as never)).toThrow(/exactly one/);
    expect(() => createFeedback({ appId: "app", delivery: configuration, onSubmit: async () => {} } as never)).toThrow(/exactly one/);
    for (const change of [
      { baseUrl: "file:///tmp" }, { baseUrl: "https://user:password@example.test" }, { baseUrl: "https://example.test/?token=x" },
      { baseUrl: "https://example.test/#fragment" }, { projectId: "" }, { triggerId: " " }, { publishableKey: "key\r\nInjected: yes" }, { timeoutMs: 0 }, { timeoutMs: Infinity },
    ]) expect(() => createDelivery({ ...configuration, ...change })).toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends text-only reports in one authenticated JSON request without browser credentials", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const cancellation = signal();
    await createDelivery(configuration)(report(), { signal: cancellation });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.example.test/v1/sdk/projects/project/triggers/form");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error", headers: { "X-Feedback-Key": "pk_example", "Content-Type": "application/json" } });
    expect(JSON.parse(init.body)).toEqual(report());
  });

  it("uploads the binary PNG then sends only its descriptor and upload ID", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response(undefined)).mockResolvedValueOnce(response(receipt()));
    vi.stubGlobal("fetch", fetcher);
    const cancellation = signal(); const value = withImage();
    await createDelivery(configuration)(value, { signal: cancellation });
    expect(fetcher).toHaveBeenCalledTimes(3);
    const descriptor = { mimeType: "image/png", width: 200, height: 100, byteSize: 3 };
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ reportId: value.id, screenshot: descriptor });
    const [url, upload] = fetcher.mock.calls[1]!;
    expect(url).toBe(ticket.url);
    expect(upload.headers).toBeUndefined();
    const parts = Array.from((upload.body as FormData).entries());
    expect(parts.map(([name]) => name)).toEqual(["key", "policy", "file"]);
    expect((parts[2]![1] as File).size).toBe(3);
    expect((parts[2]![1] as File).type).toBe("image/png");
    expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toEqual({ ...report(), screenshot: descriptor, uploadId: "upload-1" });
    for (const [, init] of fetcher.mock.calls) expect(init).toMatchObject({ credentials: "omit" });
  });

  it("short-circuits an already accepted report without another upload or event", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ alreadyAccepted: true, ...receipt() })); vi.stubGlobal("fetch", fetcher);
    await createDelivery(configuration)(withImage(), { signal: signal() });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("leaves failed uploads unsubmitted and performs no automatic retry", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response({}, false)); vi.stubGlobal("fetch", fetcher);
    await expect(createDelivery(configuration)(withImage(), { signal: signal() })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/triggers/form"))).toBe(false);
  });

  it("retries with the same report ID after a lost final response, accepting the server receipt", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response({})).mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce(response({ alreadyAccepted: true, ...receipt() })); vi.stubGlobal("fetch", fetcher);
    const send = createDelivery(configuration); const value = withImage();
    await expect(send(value, { signal: signal() })).rejects.toThrow(/connection lost/);
    await send(value, { signal: signal() });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(JSON.parse(fetcher.mock.calls[0]![1].body).reportId).toBe(value.id);
    expect(JSON.parse(fetcher.mock.calls[3]![1].body).reportId).toBe(value.id);
  });

  it("preflights image size and permits removing it before retry", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const value = withImage(); value.screenshot!.blob = { size: 8 * 1024 * 1024 + 1 } as Blob;
    const send = createDelivery(configuration);
    await expect(send(value, { signal: signal() })).rejects.toBeInstanceOf(ScreenshotTooLargeError);
    expect(fetcher).not.toHaveBeenCalled();
    delete value.screenshot;
    await send(value, { signal: signal() });
    expect(JSON.parse(fetcher.mock.calls[0]![1].body).id).toBe(value.id);
  });

  it("stops before networking and between steps when cancellation occurs", async () => {
    const controller = new AbortController(); const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    controller.abort();
    await expect(createDelivery(configuration)(report(), { signal: controller.signal })).rejects.toBeDefined();
    expect(fetcher).not.toHaveBeenCalled();
    const second = new AbortController();
    fetcher.mockImplementation(async () => { second.abort(); return response(ticket); });
    await expect(createDelivery(configuration)(withImage(), { signal: second.signal })).rejects.toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed upload tickets and receipts for another report", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ ...ticket, fields: { policy: 42 } })).mockResolvedValueOnce(response(receipt("another-report")));
    vi.stubGlobal("fetch", fetcher);
    await expect(createDelivery(configuration)(withImage(), { signal: signal() })).rejects.toThrow(/upload field/);
    await expect(createDelivery(configuration)(report(), { signal: signal() })).rejects.toThrow(/receipt/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("times out a stalled JSON body and releases its timer and caller listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    let requestSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal;
      return { ok: true, json: () => new Promise((_resolve, reject) => {
        requestSignal!.addEventListener("abort", () => reject(requestSignal!.reason), { once: true });
      }) } as Response;
    }));
    const pending = createDelivery({ ...configuration, timeoutMs: 20 })(report(), { signal: controller.signal });
    const rejected = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(20);
    await rejected;
    expect(requestSignal?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});
