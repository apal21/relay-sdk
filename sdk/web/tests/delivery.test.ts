// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTransport } from "../src/delivery";
import type { RelaySubmission } from "../src/types";

const configuration = { baseUrl: "https://api.example.test/", teamId: "team", relayId: "contact", publishableKey: "pk_example" };
const endpoint = "https://api.example.test/v1/sdk/teams/team/relays/contact";
const settings = { schemaVersion: 2, enabled: true, screenshotEnabled: true };
const uploadLimits = { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 };
const report = (): RelaySubmission => ({
  schemaVersion: 2, submissionId: "c546c5e0-8145-44a9-80e6-cd3c25aebbe3", invokedAt: "2026-11-28T00:00:00Z", kind: "data", data: { message: "Broken button" },
  app: { id: "example.app" }, sdk: { name: "@feedbackrelay/web", version: "0.1.0", platform: "web" },
  device: { viewport: { width: 200, height: 100, scale: 1, orientation: "landscape" } }, context: { userId: "synthetic" },
});
const receipt = (submissionId = report().submissionId) => ({ receipt: { id: "accepted-1", submissionId, receivedAt: "2026-11-28T00:01:00Z" } });
const ticket = { uploadId: "upload-1", url: "https://bucket.example.test/", fields: { key: "object.png", policy: "signed-policy" }, expiresAt: "2026-11-28T00:10:00Z" };
const response = (body: unknown, ok = true) => ({ ok, text: async () => JSON.stringify(body) }) as Response;
const signal = () => new AbortController().signal;
const withImage = (): RelaySubmission => ({ ...report(), screenshot: { blob: new Blob(["png"], { type: "image/png" }), mimeType: "image/png", width: 200, height: 100 } });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Relay transport", () => {
  it("validates service options before networking and uses the production default", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(settings)); vi.stubGlobal("fetch", fetcher);
    for (const change of [
      { baseUrl: "file:///tmp" }, { baseUrl: "https:example.test" }, { baseUrl: "https://user:password@example.test" },
      { baseUrl: "https://example.test/?token=x" }, { baseUrl: "https://example.test/#fragment" },
      { teamId: "" }, { teamId: " " }, { teamId: "." }, { teamId: ".." }, { publishableKey: "" }, { publishableKey: "key\r\nInjected: yes" },
    ]) expect(() => createTransport({ ...configuration, ...change })).toThrow(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
    await createTransport({ teamId: "team", relayId: "contact", publishableKey: "pk_example" }).configuration(signal());
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.feedbackrelay.app/v1/sdk/teams/team/relays/contact");
  });

  it("reads baseUrl once and rejects null or coerced objects without networking", () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const stringify = vi.fn(() => "https://api.example.test");
    for (const baseUrl of [null, { toString: stringify }]) {
      expect(() => createTransport({ ...configuration, baseUrl: baseUrl as never })).toThrow(/baseUrl must be a string/);
    }
    expect(stringify).not.toHaveBeenCalled();
    let reads = 0;
    const options = Object.defineProperty({ ...configuration }, "baseUrl", { get() { reads++; return "https://api.example.test"; } });
    createTransport(options); expect(reads).toBe(1); expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels unused error-response bodies without waiting for cancellation to settle", async () => {
    vi.useFakeTimers(); const pull = vi.fn(); const cancel = vi.fn(() => new Promise<void>(() => {}));
    const stream = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 503 })));
    await expect(createTransport(configuration).configuration(signal())).rejects.toThrow(/request failed/);
    expect(pull).not.toHaveBeenCalled(); expect(cancel).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels unused upload-response bodies before finalizing without waiting", async () => {
    vi.useFakeTimers(); const pull = vi.fn(); const cancel = vi.fn(() => new Promise<void>(() => {}));
    const stream = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(new Response(stream, { status: 201 })).mockResolvedValueOnce(response(receipt()));
    vi.stubGlobal("fetch", fetcher);
    await expect(createTransport(configuration).submit(withImage(), signal())).resolves.toEqual(receipt().receipt);
    expect(fetcher).toHaveBeenCalledTimes(3); expect(pull).not.toHaveBeenCalled(); expect(cancel).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["", " ", ".", "..", "x".repeat(129)])("rejects invalid relay IDs during initialization: %s", relayId => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    expect(() => createTransport({ ...configuration, relayId })).toThrow(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("loads fresh version-2 settings with encoded IDs and the publishable header", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(settings)).mockResolvedValueOnce(response({ ...settings, enabled: false })); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration);
    await expect(transport.configuration(signal())).resolves.toEqual({ enabled: true, screenshotEnabled: true, uploadLimits });
    await expect(transport.configuration(signal())).resolves.toEqual({ enabled: false, screenshotEnabled: true, uploadLimits });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]).toMatchObject([endpoint, { method: "GET", headers: { "X-Relay-Key": "pk_example" }, cache: "no-store", credentials: "omit", redirect: "error" }]);
    fetcher.mockResolvedValue(response(settings));
    await createTransport({ ...configuration, teamId: "team / one", relayId: "relay/two" }).configuration(signal());
    expect(fetcher.mock.calls[2]![0]).toBe("https://api.example.test/v1/sdk/teams/team%20%2F%20one/relays/relay%2Ftwo");
  });

  it.each([null, [], {}, { ...settings, schemaVersion: 1 }, { ...settings, enabled: "true" }, { ...settings, screenshotEnabled: undefined }])("rejects invalid settings: %j", async value => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(value)));
    await expect(createTransport(configuration).configuration(signal())).rejects.toThrow(/configuration/);
  });

  it.each([null, [], {}, { maxFiles: 1, maxFileBytes: 10 },
    { maxFiles: -1, maxFileBytes: 10, maxTotalFileBytes: 20 }, { maxFiles: 1.5, maxFileBytes: 10, maxTotalFileBytes: 20 },
    { maxFiles: 1, maxFileBytes: Number.MAX_SAFE_INTEGER + 1, maxTotalFileBytes: 20 },
    { maxFiles: 1, maxFileBytes: "10", maxTotalFileBytes: 20 },
  ])("rejects absent members or invalid advertised upload limits: %j", async uploadLimits => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ ...settings, uploadLimits })));
    await expect(createTransport(configuration).configuration(signal())).rejects.toThrow(/upload limits/);
  });

  it("accepts explicit zero upload limits as valid backend configuration", async () => {
    const uploadLimits = { maxFiles: 0, maxFileBytes: 0, maxTotalFileBytes: 0 };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ ...settings, uploadLimits })));
    await expect(createTransport(configuration).configuration(signal())).resolves.toEqual({ enabled: true, screenshotEnabled: true, uploadLimits });
  });

  it("bounds response bodies and rejects malformed JSON", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(" ".repeat(64 * 1024 + 1))).mockResolvedValueOnce(new Response("not JSON"))
      .mockResolvedValueOnce(new Response(" ".repeat(64 * 1024 + 1))); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration);
    await expect(transport.configuration(signal())).rejects.toThrow(/64 KiB/);
    await expect(transport.configuration(signal())).rejects.toThrow();
    await expect(transport.submit(report(), signal())).rejects.toThrow(/64 KiB/);
  });

  it("cancels oversized response streams without reading their remaining chunks", async () => {
    let reads = 0; const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { reads++; controller.enqueue(new Uint8Array(32 * 1024)); }, cancel,
    }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)));
    await expect(createTransport(configuration).configuration(signal())).rejects.toThrow(/64 KiB/);
    expect(reads).toBe(3); expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized declared response lengths without reading their bodies", async () => {
    const pull = vi.fn(); const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { headers: { "Content-Length": String(64 * 1024 + 1) } })));
    await expect(createTransport(configuration).configuration(signal())).rejects.toThrow(/64 KiB/);
    expect(pull).not.toHaveBeenCalled(); expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("keeps request timeouts active while reading a stalled response stream", async () => {
    vi.useFakeTimers(); const cancel = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }, { highWaterMark: 0 }))));
    const pending = createTransport(configuration).configuration(signal());
    const rejected = expect(pending).rejects.toThrow(/cancel/);
    await vi.advanceTimersByTimeAsync(30_000); await rejected;
    expect(cancel).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });

  it("posts JSON to the same URL and returns its validated receipt", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(settings)).mockResolvedValueOnce(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration); await transport.configuration(signal());
    await expect(transport.submit(report(), signal())).resolves.toEqual(receipt().receipt);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe(endpoint); expect(url).toBe(fetcher.mock.calls[0]![0]);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error", headers: { "X-Relay-Key": "pk_example", "Content-Type": "application/json" } });
    expect(JSON.parse(init.body)).toEqual(report());
  });

  it("uploads binary PNG bytes without the publishable key and finalizes only metadata", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response(undefined)).mockResolvedValueOnce(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const value = withImage(); await expect(createTransport(configuration).submit(value, signal())).resolves.toEqual(receipt().receipt);
    const descriptor = { mimeType: "image/png", width: 200, height: 100, byteSize: 3 };
    expect(fetcher).toHaveBeenCalledTimes(3); expect(fetcher.mock.calls[0]![0]).toBe(endpoint + "/uploads");
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ submissionId: value.submissionId, screenshot: descriptor });
    const [url, upload] = fetcher.mock.calls[1]!; expect(url).toBe(ticket.url); expect(upload.headers).toBeUndefined();
    const parts = Array.from((upload.body as FormData).entries()); expect(parts.map(([name]) => name)).toEqual(["key", "policy", "file"]);
    const file = parts[2]![1] as File; expect(file.size).toBe(3); expect(file.type).toBe("image/png"); expect(await file.text()).toBe("png");
    expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toEqual({ ...report(), screenshot: descriptor, uploadId: "upload-1" });
    for (const [, init] of fetcher.mock.calls) expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
  });

  it("preserves repeated file fields as multipart alongside screenshot metadata", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response(undefined)).mockResolvedValueOnce(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const form = new FormData(); form.append("topic", "one"); form.append("topic", "two");
    form.append("attachments", new File([new Uint8Array([0, 255, 1])], "first.bin", { type: "application/octet-stream" }));
    form.append("attachments", new File(["hello"], "second.txt", { type: "text/plain" }));
    await expect(createTransport(configuration).submit(withImage(), signal(), form)).resolves.toEqual(receipt().receipt);
    const [url, init] = fetcher.mock.calls[2]!;
    expect(url).toBe(endpoint); expect(init.headers).toEqual({ "X-Relay-Key": "pk_example" });
    const body = init.body as FormData; expect(body.getAll("topic")).toEqual(["one", "two"]);
    const files = body.getAll("attachments") as File[];
    expect(files.map(file => [file.name, file.type])).toEqual([["first.bin", "application/octet-stream"], ["second.txt", "text/plain"]]);
    expect(Array.from(new Uint8Array(await files[0]!.arrayBuffer()))).toEqual([0, 255, 1]); expect(await files[1]!.text()).toBe("hello");
    const metadata = JSON.parse(body.get("_relay_metadata") as string);
    expect(metadata).not.toHaveProperty("data"); expect(metadata).toMatchObject({ kind: "data", submissionId: report().submissionId, uploadId: ticket.uploadId, screenshot: { byteSize: 3 } });
  });

  it("does not send multipart files after an existing screenshot acceptance receipt", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const form = new FormData(); form.append("file", new File(["hello"], "file.txt"));
    await expect(createTransport(configuration).submit(withImage(), signal(), form)).resolves.toEqual(receipt().receipt);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(form.has("_relay_metadata")).toBe(false);
  });

  it("accepts a receipt-only upload response without another upload or finalization", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    await expect(createTransport(configuration).submit(withImage(), signal())).resolves.toEqual(receipt().receipt);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("validates a present upload receipt before considering ticket fields", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ ...ticket, receipt: { ...receipt().receipt, submissionId: "another" } })); vi.stubGlobal("fetch", fetcher);
    await expect(createTransport(configuration).submit(withImage(), signal())).rejects.toThrow(/receipt/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("does not finalize failed screenshots or retry automatically, multipart=%s", async multipart => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response({}, false)); vi.stubGlobal("fetch", fetcher);
    const form = multipart ? new FormData() : undefined; form?.append("file", new File(["hello"], "file.txt"));
    await expect(createTransport(configuration).submit(withImage(), signal(), form)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2); expect(fetcher.mock.calls.some(([url]) => url === endpoint)).toBe(false);
    if (form) expect(form.has("_relay_metadata")).toBe(false);
  });

  it("retries explicitly with the same submission ID after a lost final response", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response(undefined)).mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration); const value = withImage();
    await expect(transport.submit(value, signal())).rejects.toThrow(/connection lost/);
    await expect(transport.submit(value, signal())).resolves.toEqual(receipt().receipt);
    expect(fetcher).toHaveBeenCalledTimes(4);
    for (const index of [0, 3]) expect(JSON.parse(fetcher.mock.calls[index]![1].body).submissionId).toBe(value.submissionId);
  });

  it("rejects oversized screenshots with an actionable error before requesting a ticket", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const value = withImage(); value.screenshot!.blob = { size: 8 * 1024 * 1024 + 1 } as Blob;
    const transport = createTransport(configuration);
    await expect(transport.submit(value, signal())).rejects.toMatchObject({ code: "screenshot-too-large", submissionId: value.submissionId, message: expect.stringContaining("screenshot: false") });
    expect(fetcher).not.toHaveBeenCalled(); delete value.screenshot;
    await expect(transport.submit(value, signal())).resolves.toEqual(receipt().receipt);
  });

  it("bounds the complete JSON report before networking", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(createTransport(configuration).submit({ ...report(), data: "x".repeat(128 * 1024) }, signal())).rejects.toThrow(/128 KiB/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([{}, { receipt: null }, { receipt: { ...receipt().receipt, id: "" } }, { receipt: { ...receipt().receipt, submissionId: "another" } },
    { receipt: { ...receipt().receipt, receivedAt: 12 } }, { receipt: { ...receipt().receipt, receivedAt: "invalid-date" } }, { receipt: { id: "old", reportId: report().submissionId, receivedAt: "date" } },
  ])("rejects missing, malformed or mismatched receipts: %j", async value => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(value)));
    await expect(createTransport(configuration).submit(report(), signal())).rejects.toThrow(/receipt/);
  });

  it.each([{ ...ticket, fields: { policy: 42 } }, { ...ticket, uploadId: "" }, { ...ticket, uploadId: "x".repeat(129) },
    { ...ticket, fields: [] }, { ...ticket, expiresAt: "invalid-date" }, { ...ticket, url: "https://user:password@bucket.example.test" }, { ...ticket, url: "file:///tmp" },
  ])("rejects malformed upload tickets without uploading: %j", async value => {
    const fetcher = vi.fn().mockResolvedValue(response(value)); vi.stubGlobal("fetch", fetcher);
    await expect(createTransport(configuration).submit(withImage(), signal())).rejects.toThrow(); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("stops before networking and between upload steps on cancellation", async () => {
    const controller = new AbortController(); controller.abort(); const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration);
    await expect(transport.configuration(controller.signal)).rejects.toThrow(/cancel/);
    await expect(transport.submit(report(), controller.signal)).rejects.toThrow(/cancel/); expect(fetcher).not.toHaveBeenCalled();
    const second = new AbortController(); fetcher.mockImplementation(async () => { second.abort(); return response(ticket); });
    await expect(transport.submit(withImage(), second.signal)).rejects.toThrow(/cancel/); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["configuration", "submit"] as const)("timeouts cover stalled %s bodies and release listeners", async method => {
    vi.useFakeTimers(); const controller = new AbortController(); const remove = vi.spyOn(controller.signal, "removeEventListener"); let requestSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal;
      return { ok: true, text: () => new Promise((_resolve, reject) => { requestSignal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); }) } as Response;
    }));
    const transport = createTransport(configuration);
    const pending = method === "configuration" ? transport.configuration(controller.signal) : transport.submit(report(), controller.signal);
    const rejected = expect(pending).rejects.toThrow(); await vi.advanceTimersByTimeAsync(30_000); await rejected;
    expect(requestSignal?.aborted).toBe(true); expect(controller.signal.aborted).toBe(false);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function)); expect(vi.getTimerCount()).toBe(0);
  });

  it("does not finalize a binary upload that resolves after its request timeout", async () => {
    vi.useFakeTimers(); let resolve!: (value: Response) => void;
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockImplementationOnce(() => new Promise<Response>(yes => { resolve = yes; })); vi.stubGlobal("fetch", fetcher);
    const pending = createTransport(configuration).submit(withImage(), signal()); const rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30_001); resolve(response(undefined)); await rejected;
    expect(fetcher).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
});
