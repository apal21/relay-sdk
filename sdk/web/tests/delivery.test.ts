// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTransport, request } from "../src/delivery";
import type { RelaySubmission } from "../src/types";

const configuration = { baseUrl: "https://api.example.test/", teamId: "team", relayId: "contact", publishableKey: "pk_example" };
const endpoint = "https://api.example.test/v1/sdk/teams/team/relays/contact";
const report = (): RelaySubmission => ({
  schemaVersion: 2, submissionId: "c546c5e0-8145-44a9-80e6-cd3c25aebbe3", invokedAt: "2026-11-28T00:00:00Z", kind: "data", data: { message: "Broken button" },
  app: { id: "example.app" }, sdk: { name: "@feedbackrelay/web", version: "0.1.2", platform: "web" },
  device: { viewport: { width: 200, height: 100, scale: 1, orientation: "landscape" } }, context: { userId: "synthetic" },
});
const receipt = (submissionId = report().submissionId) => ({ receipt: { id: "accepted-1", submissionId, receivedAt: "2026-11-28T00:01:00Z" } });
const ticket = { uploadId: "upload-1", url: "https://bucket.example.test/", fields: { key: "object.png", policy: "signed-policy" }, expiresAt: "2026-11-28T00:10:00Z" };
const response = (body: unknown, ok = true) => ({ ok, text: async () => JSON.stringify(body) }) as Response;
const errorResponse = (status: number, code?: string, retryAfter?: string) => new Response(
  JSON.stringify({ detail: { code } }),
  { status, headers: { "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": retryAfter } : {}) } },
);
const signal = () => new AbortController().signal;
const withImage = (): RelaySubmission => ({ ...report(), screenshot: { blob: new Blob(["png"], { type: "image/png" }), mimeType: "image/png", width: 200, height: 100 } });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Relay transport", () => {
  it("validates service options before networking and uses the production default", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    for (const change of [
      { baseUrl: "file:///tmp" }, { baseUrl: "https:example.test" }, { baseUrl: "https://user:password@example.test" },
      { baseUrl: "https://example.test/?token=x" }, { baseUrl: "https://example.test/#fragment" },
      { baseUrl: "https://example.test/?" }, { baseUrl: "https://example.test/#" },
      { teamId: "" }, { teamId: " " }, { teamId: "." }, { teamId: ".." }, { publishableKey: "" }, { publishableKey: "key\r\nInjected: yes" },
    ]) expect(() => createTransport({ ...configuration, ...change })).toThrow(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
    await createTransport({ teamId: "team", relayId: "contact", publishableKey: "pk_example" }).submit(report(), signal());
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.feedbackrelay.app/v1/sdk/teams/team/relays/contact");
  });

  it("preserves encoded query and fragment characters in a base path", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(receipt())); vi.stubGlobal("fetch", fetcher);
    await createTransport({ ...configuration, baseUrl: "https://api.example.test/prefix%3F%23/" }).submit(report(), signal());
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.example.test/prefix%3F%23/v1/sdk/teams/team/relays/contact");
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
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 400 })));
    await expect(createTransport(configuration).submit(report(), signal())).rejects.toThrow(/request failed/);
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


  it("bounds response bodies and rejects malformed JSON", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(" ".repeat(64 * 1024 + 1))).mockResolvedValueOnce(new Response("not JSON"))
      .mockResolvedValueOnce(new Response(" ".repeat(64 * 1024 + 1))); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration);
    await expect(transport.submit(report(), signal())).rejects.toThrow(/64 KiB/);
    await expect(transport.submit(report(), signal())).rejects.toThrow();
    await expect(transport.submit(report(), signal())).rejects.toThrow(/64 KiB/);
  });

  it("cancels oversized response streams without reading their remaining chunks", async () => {
    let reads = 0; const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { reads++; controller.enqueue(new Uint8Array(32 * 1024)); }, cancel,
    }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)));
    await expect(createTransport(configuration).submit(report(), signal())).rejects.toThrow(/64 KiB/);
    expect(reads).toBe(3); expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized declared response lengths without reading their bodies", async () => {
    const pull = vi.fn(); const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { headers: { "Content-Length": String(64 * 1024 + 1) } })));
    await expect(createTransport(configuration).submit(report(), signal())).rejects.toThrow(/64 KiB/);
    expect(pull).not.toHaveBeenCalled(); expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("keeps request timeouts active while reading a stalled response stream", async () => {
    vi.useFakeTimers(); const cancel = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }, { highWaterMark: 0 }))));
    const pending = request(endpoint, { method: "POST" }, signal());
    const rejected = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(30_000); await rejected;
    expect(cancel).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });

  it("contains a throwing reader-cancel callback and rejects once the host read settles", async () => {
    let finish!: (value: ReadableStreamReadResult<Uint8Array>) => void;
    const reader = {
      read: vi.fn(() => new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => { finish = resolve; })),
      cancel: vi.fn(() => { throw new Error("Host cancel failed"); }),
      releaseLock: vi.fn(() => { throw new Error("Host release failed"); }),
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, body: { getReader: () => reader } }));
    const controller = new AbortController(); const pending = createTransport(configuration).submit(report(), controller.signal);
    const rejected = expect(pending).rejects.toThrow(/cancel/);
    for (let index = 0; index < 8; index++) await Promise.resolve();
    expect(reader.read).toHaveBeenCalledTimes(1); expect(() => controller.abort()).not.toThrow(); expect(reader.cancel).toHaveBeenCalledTimes(1);
    finish({ done: true, value: undefined }); await rejected; expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("preserves a valid receipt when releasing the response reader throws", async () => {
    const reader = {
      read: vi.fn().mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(JSON.stringify(receipt())) }).mockResolvedValueOnce({ done: true }),
      cancel: vi.fn().mockResolvedValue(undefined), releaseLock: vi.fn(() => { throw new Error("Host release failed"); }),
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, body: { getReader: () => reader } }));
    await expect(createTransport(configuration).submit(report(), signal())).resolves.toEqual(receipt().receipt);
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it("posts JSON to the same URL and returns its validated receipt", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(receipt())); vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration);
    await expect(transport.submit(report(), signal())).resolves.toEqual(receipt().receipt);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(endpoint);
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

  it.each([false, true])("does not finalize permanently failed screenshots, multipart=%s", async multipart => {
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(errorResponse(403)); vi.stubGlobal("fetch", fetcher);
    const form = multipart ? new FormData() : undefined; form?.append("file", new File(["hello"], "file.txt"));
    await expect(createTransport(configuration).submit(withImage(), signal(), form)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2); expect(fetcher.mock.calls.some(([url]) => url === endpoint)).toBe(false);
    if (form) expect(form.has("_relay_metadata")).toBe(false);
  });

  it("retries a lost final response with the same payload and no repeated screenshot upload", async () => {
    vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0.5);
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockResolvedValueOnce(response(undefined))
      .mockRejectedValueOnce(new TypeError("connection lost")).mockResolvedValueOnce(response(receipt()));
    vi.stubGlobal("fetch", fetcher);
    const transport = createTransport(configuration); const value = withImage();
    const result = expect(transport.submit(value, signal())).resolves.toEqual(receipt().receipt);
    await vi.runAllTimersAsync(); await result;
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.slice(2).map(([url]) => url)).toEqual([endpoint, endpoint]);
    expect(fetcher.mock.calls[2]![1].body).toBe(fetcher.mock.calls[3]![1].body);
    expect(JSON.parse(fetcher.mock.calls[3]![1].body).submissionId).toBe(value.submissionId);
  });

  it("backs off exponentially and stops after four total attempts", async () => {
    vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0.5);
    const attemptedAt: number[] = [];
    const fetcher = vi.fn(async () => { attemptedAt.push(performance.now()); return errorResponse(503, "unavailable"); });
    vi.stubGlobal("fetch", fetcher);
    const result = expect(createTransport(configuration).submit(report(), signal())).rejects.toMatchObject({ details: { status: 503, serverCode: "unavailable" } });
    await vi.runAllTimersAsync(); await result;
    expect(attemptedAt.map(time => time - attemptedAt[0]!)).toEqual([0, 250, 750, 1750]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["60", "Mon, 30 Nov 2026 00:01:00 GMT"])("honors Retry-After %s and preserves multipart fields and ID", async retryAfter => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-30T00:00:00Z")); vi.spyOn(Math, "random").mockReturnValue(0.5);
    const fetcher = vi.fn().mockResolvedValueOnce(errorResponse(429, "workspace_ingest_limit", retryAfter)).mockResolvedValueOnce(response(receipt()));
    vi.stubGlobal("fetch", fetcher);
    const form = new FormData(); form.append("tag", "one"); form.append("tag", "two");
    form.append("file", new File([new Uint8Array([0, 255])], "fixture.bin"));
    const result = expect(createTransport(configuration).submit(report(), signal(), form)).resolves.toEqual(receipt().receipt);
    await vi.advanceTimersByTimeAsync(60_249); expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); await result;
    expect(fetcher).toHaveBeenCalledTimes(2);
    const first = fetcher.mock.calls[0]![1].body as FormData;
    expect(fetcher.mock.calls[1]![1].body).toBe(first);
    expect(first.getAll("tag")).toEqual(["one", "two"]);
    expect(first.getAll("_relay_metadata")).toHaveLength(1);
    expect(JSON.parse(first.get("_relay_metadata") as string).submissionId).toBe(report().submissionId);
    expect(new Uint8Array(await (first.get("file") as File).arrayBuffer())).toEqual(new Uint8Array([0, 255]));
  });

  it.each([[400, "invalid_data"], [401, "unauthorized"], [403, "forbidden"], [422, "validation_error"], [429, "monthly_report_limit"], [429, "monthly_limit"], [429, "workspace_read_only"]])(
    "does not retry a terminal %s %s",
    async (status, code) => {
      const fetcher = vi.fn().mockResolvedValueOnce(errorResponse(status, code, "1")); vi.stubGlobal("fetch", fetcher);
      await expect(createTransport(configuration).submit(report(), signal())).rejects.toMatchObject({ retryable: false, details: { status, serverCode: code } });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it("returns the server delay without retrying early when it falls beyond the budget", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(errorResponse(429, "platform_ingest_limit", "120")); vi.stubGlobal("fetch", fetcher);
    await expect(createTransport(configuration).submit(report(), signal())).rejects.toMatchObject({ details: { status: 429, retryAfterMs: 120_000 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("cancels the backoff timer without issuing another request", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetcher = vi.fn().mockResolvedValueOnce(errorResponse(429, "workspace_ingest_limit", "1")); vi.stubGlobal("fetch", fetcher);
    const result = expect(createTransport(configuration).submit(report(), controller.signal)).rejects.toThrow(/cancelled/);
    await vi.advanceTimersByTimeAsync(0); expect(vi.getTimerCount()).toBe(1);
    controller.abort(); await result;
    expect(fetcher).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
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
    await expect(transport.submit(report(), controller.signal)).rejects.toThrow(/cancel/); expect(fetcher).not.toHaveBeenCalled();
    const second = new AbortController(); fetcher.mockImplementation(async () => { second.abort(); return response(ticket); });
    await expect(transport.submit(withImage(), second.signal)).rejects.toThrow(/cancel/); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("timeouts cover stalled response bodies and release listeners", async () => {
    vi.useFakeTimers(); const controller = new AbortController(); const remove = vi.spyOn(controller.signal, "removeEventListener"); let requestSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal;
      return { ok: true, text: () => new Promise((_resolve, reject) => { requestSignal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); }) } as Response;
    }));
    const pending = request(endpoint, { method: "POST" }, controller.signal);
    const rejected = expect(pending).rejects.toThrow(); await vi.advanceTimersByTimeAsync(30_000); await rejected;
    expect(requestSignal?.aborted).toBe(true); expect(controller.signal.aborted).toBe(false);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function)); expect(vi.getTimerCount()).toBe(0);
  });

  it("does not finalize a binary upload that resolves after its request timeout", async () => {
    vi.useFakeTimers(); let resolve!: (value: Response) => void;
    const fetcher = vi.fn().mockResolvedValueOnce(response(ticket)).mockImplementationOnce(() => new Promise<Response>(yes => { resolve = yes; }))
      .mockResolvedValueOnce(errorResponse(403)); vi.stubGlobal("fetch", fetcher);
    const pending = createTransport(configuration).submit(withImage(), signal()); const rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30_001); resolve(response(undefined)); await vi.runAllTimersAsync(); await rejected;
    expect(fetcher).toHaveBeenCalledTimes(3); expect(fetcher.mock.calls.slice(1).map(([url]) => url)).toEqual([ticket.url, ticket.url]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
