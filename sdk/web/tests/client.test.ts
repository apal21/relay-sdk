// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRelayClient, RelaySendError } from "../src/index";
import { captureViewport } from "../src/capture";
import type { RelayOptions } from "../src/types";

vi.mock("../src/capture", () => ({ captureViewport: vi.fn() }));
const capture = vi.mocked(captureViewport);
const clients: ReturnType<typeof createRelayClient>[] = [];
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (reason?: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const response = (value: unknown, ok = true) => ({ ok, text: async () => JSON.stringify(value) }) as Response;
const fixture = (changes: Partial<RelayOptions> = {}) => { const value = createRelayClient({ appId: "example.app", teamId: "team", relayId: "contact", publishableKey: "pk_test", baseUrl: "https://api.example.test", ...changes }); clients.push(value); return value; };
const reports: Record<string, unknown>[] = [];
const multiparts: FormData[] = [];
const defaultFetch = async (_url: unknown, init: RequestInit) => {
  if (init.method !== "POST") throw new Error("Settings requests are not permitted");
  const report = init.body instanceof FormData ? JSON.parse(init.body.get("_relay_metadata") as string) : JSON.parse(init.body as string);
  if (init.body instanceof FormData) multiparts.push(init.body);
  reports.push(report);
  return response({ receipt: { id: "accepted", submissionId: report.submissionId, receivedAt: "2026-11-30T00:00:00Z" } });
};
const fetcher = vi.fn(defaultFetch);
const gated = (pending: Promise<unknown>) => async (url: unknown, init: RequestInit) => { const result = await defaultFetch(url, init); await pending; return result; };

beforeEach(() => { capture.mockReset().mockResolvedValue(undefined); fetcher.mockReset().mockImplementation(defaultFetch); reports.length = 0; multiparts.length = 0; vi.stubGlobal("fetch", fetcher); document.body.innerHTML = '<button id="existing">Host control</button>'; });
afterEach(() => { clients.splice(0).forEach(client => client.destroy()); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("explicit data-only sending", () => {
  it("infers only the browser origin once when appId is omitted", async () => {
    const browser = { location: new URL("https://shop.example.test:8443/settings?private=value#details") };
    vi.stubGlobal("window", browser);
    const client = fixture({ appId: undefined, screenshot: false });
    browser.location = new URL("https://other.example.test/changed");
    await client.send({ message: "first" });
    await client.send({ message: "second" });
    expect(reports.map(report => report.app)).toEqual([
      { id: "https://shop.example.test:8443" },
      { id: "https://shop.example.test:8443" },
    ]);
  });
  it("trims an explicit appId without accessing the browser origin", async () => {
    const location = vi.fn(() => { throw new Error("Origin unavailable"); });
    vi.stubGlobal("window", { get location() { return location(); } });
    await fixture({ appId: "  com.example.custom  ", screenshot: false }).send({});
    expect(reports[0]!.app).toEqual({ id: "com.example.custom" });
    expect(location).not.toHaveBeenCalled();
  });
  it.each([null, false, 42, {}, "", "  ", "x".repeat(513)])("rejects an invalid explicit appId: %j", appId => {
    expect(() => fixture({ appId: appId as never })).toThrow(/appId/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["null", "", "not a URL"])("uses unknown for an opaque or unavailable origin: %s", async origin => {
    vi.stubGlobal("window", { location: { origin } });
    await fixture({ appId: undefined, screenshot: false }).send({});
    expect(reports[0]!.app).toEqual({ id: "unknown" });
  });
  it("uses unknown when reading the browser origin throws", async () => {
    vi.stubGlobal("window", { get location() { throw new Error("Origin unavailable"); } });
    await fixture({ appId: undefined, screenshot: false }).send({});
    expect(reports[0]!.app).toEqual({ id: "unknown" });
  });
  it("has no network, listener or UI side effects during initialization", () => {
    const listen = vi.spyOn(document, "addEventListener"); const client = fixture();
    expect(fetcher).not.toHaveBeenCalled(); expect(document.body.children).toHaveLength(1);
    expect(listen).not.toHaveBeenCalled();
    expect(Object.keys(client).sort()).toEqual(["clearContext", "destroy", "send", "setContext"]);
  });
  it("handles an ignored send rejection privately while preserving the original rejected result", async () => {
    const unhandled = vi.fn(); process.on("unhandledRejection", unhandled);
    fetcher.mockRejectedValueOnce(new Error("Synthetic offline failure"));
    const pending = fixture().send({ message: "feedback" });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(pending).rejects.toMatchObject({ code: "delivery", submissionId: expect.any(String) });
    } finally { await pending.catch(() => {}); process.removeListener("unhandledRejection", unhandled); }
  });
  it("continues sending when a viewport getter is unavailable", async () => {
    const previous = Object.getOwnPropertyDescriptor(window, "innerWidth")!;
    Object.defineProperty(window, "innerWidth", { configurable: true, get() { throw new Error("Viewport unavailable"); } });
    try {
      await expect(fixture().send({ message: "feedback" }, { screenshot: false })).resolves.toHaveProperty("id", "accepted");
      expect(reports[0]!.device).not.toHaveProperty("viewport");
    } finally { Object.defineProperty(window, "innerWidth", previous); }
  });
  it("posts each value directly to its fixed relay without fetching settings", async () => {
    const client = fixture(); const custom = fixture({ relayId: "custom" });
    const first = await client.send({ message: "hello", count: 0, active: false });
    const second = await custom.send(["value", null]);
    expect(fetcher.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      ["https://api.example.test/v1/sdk/teams/team/relays/contact", "POST"],
      ["https://api.example.test/v1/sdk/teams/team/relays/custom", "POST"],
    ]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { "X-Relay-Key": "pk_test", "Content-Type": "application/json" }, credentials: "omit", redirect: "error" });
    expect(reports[0]).toMatchObject({ schemaVersion: 2, submissionId: first.submissionId, kind: "data", data: { message: "hello", count: 0, active: false }, app: { id: "example.app" }, sdk: { name: "@feedbackrelay/web" }, context: {} });
    expect(reports[0]).not.toHaveProperty("message"); expect(reports[0]).not.toHaveProperty("form"); expect(reports[0]).not.toHaveProperty("answers");
    expect(second).toEqual({ id: "accepted", submissionId: expect.any(String), receivedAt: "2026-11-30T00:00:00Z" });
    expect(second.submissionId).not.toBe(first.submissionId);
  });
  it("uses the production URL by default", async () => {
    const client = fixture({ baseUrl: undefined }); await client.send("hello");
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.feedbackrelay.app/v1/sdk/teams/team/relays/contact");
  });
  it("binds the relay at initialization and treats a string send argument as data", async () => {
    const options = { appId: "example.app", teamId: "team", relayId: "fixed", publishableKey: "pk_test", baseUrl: "https://api.example.test" };
    const client = createRelayClient(options); clients.push(client); options.relayId = "changed";
    await client.send("contact");
    expect(reports[0]!.data).toBe("contact");
    expect(fetcher.mock.calls[0]![1].headers).toEqual({ "X-Relay-Key": "pk_test", "Content-Type": "application/json" });
    expect(JSON.parse(fetcher.mock.calls[0]![1].body as string)).toMatchObject({ schemaVersion: 2, kind: "data", data: "contact" });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://api.example.test/v1/sdk/teams/team/relays/fixed",
    ]);
  });
  it("rejects old per-send relay signatures and nonplain options without changing valid string data", async () => {
    const client = fixture();
    await expect(Reflect.apply(client.send, client, ["old-relay", { message: "old payload" }, { screenshot: false }])).rejects.toMatchObject({ code: "invalid-options" });
    await expect(client.send("old-relay", { message: "old payload" } as never)).rejects.toMatchObject({ code: "invalid-options" });
    class Options { screenshot = false; }
    await expect(client.send("value", new Options())).rejects.toMatchObject({ code: "invalid-options" });
    expect(fetcher).not.toHaveBeenCalled();
    await client.send("string data", { screenshot: false, context: { source: "valid" } });
    expect(reports[0]).toMatchObject({ data: "string data", context: { source: "valid" } });
  });
  it("accepts plain options, JSON and context from another same-origin window", async () => {
    const frame = document.createElement("iframe"); document.body.append(frame);
    try {
      const realm = frame.contentWindow as Window & typeof globalThis;
      const input = realm.JSON.parse('{"secret":"explicit value"}');
      const options = realm.JSON.parse('{"screenshot":false,"context":{"userId":"iframe-user"}}');
      expect(Object.getPrototypeOf(options)).not.toBe(Object.prototype);
      await fixture().send(input, options);
      expect(reports[0]).toMatchObject({ kind: "data", data: { secret: "explicit value" }, context: { userId: "iframe-user" } });
    } finally { frame.remove(); }
  });
  it("copies input, context, diagnostics and time before the submission request completes", async () => {
    const pending = deferred<Response>(); const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementationOnce(gated(pending.promise));
    const input = { nested: { value: 42 } }; const context = { account: { id: "before" } };
    const client = fixture({ context }); const started = Date.now(); const send = client.send(input);
    input.nested.value = 0; context.account.id = "after"; client.setContext({ next: true });
    pending.resolve(response({})); await send;
    expect(reports[0]).toMatchObject({ data: { nested: { value: 42 } }, context: { account: { id: "before" } } });
    expect(Date.parse(reports[0]!.invokedAt as string)).toBeGreaterThanOrEqual(started);
    expect(Date.parse(reports[0]!.invokedAt as string)).toBeLessThanOrEqual(Date.now());
    expect(fetcher.getMockImplementation()).toBe(original);
  });
  it("validates and uses the same submission ID, privacy setting and context getter values", async () => {
    const reads = { id: 0, screenshot: 0, context: 0 };
    const id = "7af95c73-1001-42cc-a9a7-fae353537265";
    const options = {
      get submissionId() { return ++reads.id === 1 ? id : "changed"; },
      get screenshot() { return ++reads.screenshot !== 1; },
      get context() { return { userId: ++reads.context === 1 ? "before" : "changed" }; },
    };
    await fixture().send({}, options);
    expect(reads).toEqual({ id: 1, screenshot: 1, context: 1 });
    expect(reports[0]).toMatchObject({ submissionId: id, context: { userId: "before" } });
    expect(capture).not.toHaveBeenCalled();
  });
  it("retains invocation identity when reading an option changes stored context", async () => {
    const client = fixture({ context: { userId: "before" } });
    await client.send({}, { get screenshot() { client.setContext({ userId: "after" }); return false; } });
    await client.send({}, { screenshot: false });
    expect(reports.map(report => report.context)).toEqual([{ userId: "before" }, { userId: "after" }]);
  });
  it("replaces per-send context, and supports context replacement and clearing", async () => {
    const client = fixture({ context: { original: true } });
    await client.send(null, { context: { once: true } });
    client.setContext({ next: true }); await client.send(false);
    client.clearContext(); await client.send(0);
    expect(reports.map(report => report.context)).toEqual([{ once: true }, { next: true }, {}]);
  });
  it("rejects an explicitly null initial context", () => {
    expect(() => fixture({ context: null as never })).toThrow(/context/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects null per-send context instead of reusing stored identity", async () => {
    const client = fixture({ context: { userId: "stored" } });
    await expect(client.send({}, { context: null as never })).rejects.toMatchObject({ code: "invalid-data", message: expect.stringContaining("context") });
    expect(fetcher).not.toHaveBeenCalled();
    await client.send({});
    expect(reports[0]!.context).toEqual({ userId: "stored" });
  });
  it.each([false, true])("snapshots context before arbitrary input inspection, custom class: %s", async custom => {
    const client = fixture({ context: { userId: "before" } });
    class Details { value = 42; }
    const input = new Proxy(custom ? new Details() : { value: 42 }, {
      ownKeys(target) { client.setContext({ userId: "after" }); return Reflect.ownKeys(target); },
    });
    await client.send(input);
    await client.send({});
    expect(reports.map(report => report.context)).toEqual([{ userId: "before" }, { userId: "after" }]);
  });
  it("preserves FormData strings and repeated names without coercing values", async () => {
    const data = new FormData(); data.append("tag", "one"); data.append("tag", "two"); data.append("count", "0");
    await fixture().send(data);
    expect(reports[0]).not.toHaveProperty("data"); expect(reports[0]!.kind).toBe("data");
    expect(multiparts[0]!.getAll("tag")).toEqual(["one", "two"]); expect(multiparts[0]!.get("count")).toBe("0");
    expect(data.has("_relay_metadata")).toBe(false);
  });
  it("snapshots form text and files before delivery without reading file bytes", async () => {
    const pending = deferred<Response>(); fetcher.mockImplementationOnce(gated(pending.promise));
    const file = new File(["original"], "sample.txt", { type: "text/plain" });
    const read = vi.fn(() => { throw new Error("File contents must not be read by the SDK"); });
    Object.defineProperty(file, "arrayBuffer", { value: read });
    const data = new FormData(); data.append("message", "before"); data.append("file", file);
    const sending = fixture().send(data);
    data.set("message", "after"); data.append("extra", "late"); pending.resolve(response({})); await sending;
    expect(multiparts[0]!.get("message")).toBe("before"); expect(multiparts[0]!.has("extra")).toBe(false);
    const uploaded = multiparts[0]!.get("file") as File;
    expect([uploaded.name, uploaded.type, uploaded.size]).toEqual(["sample.txt", "text/plain", 8]); expect(read).not.toHaveBeenCalled();
  });
  it("allows a larger file through explicit local upload limits", async () => {
    await fixture({ uploadLimits: { maxFiles: 1, maxFileBytes: 5 * 1024 * 1024, maxTotalFileBytes: 5 * 1024 * 1024 } }).send(new Blob([new Uint8Array(3 * 1024 * 1024 + 1)]));
    expect((multiparts[0]!.get("file") as File).size).toBe(3 * 1024 * 1024 + 1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    { maxFiles: 0, maxFileBytes: 100, maxTotalFileBytes: 100 },
    { maxFiles: 10, maxFileBytes: 1, maxTotalFileBytes: 100 },
    { maxFiles: 10, maxFileBytes: 100, maxTotalFileBytes: 1 },
  ])("rejects files exceeding local limits before capture or networking: %j", async limits => {
    await expect(fixture({ uploadLimits: limits }).send(new File(["file"], "file.txt"))).rejects.toMatchObject({ code: "invalid-data" });
    expect(fetcher).not.toHaveBeenCalled(); expect(capture).not.toHaveBeenCalled();
  });
  it("uses local defaults when upload limits are omitted", async () => {
    const client = fixture(); const text = new FormData(); text.append("message", "text only");
    await client.send(text);
    await client.send(new Blob(["file"]));
    expect(fetcher).toHaveBeenCalledTimes(2); expect(multiparts).toHaveLength(2);
    await expect(client.send(new Blob([new Uint8Array(3 * 1024 * 1024 + 1)]))).rejects.toMatchObject({ code: "invalid-data" });
    const many = new FormData(); for (let index = 0; index < 11; index++) many.append("files", new Blob(["x"]), `${index}.txt`);
    await expect(client.send(many)).rejects.toMatchObject({ code: "invalid-data" });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(multiparts).toHaveLength(2);
  });
  it.each([
    { maxFiles: 0, maxFileBytes: 100, maxTotalFileBytes: 100 },
    { maxFiles: 10, maxFileBytes: 0, maxTotalFileBytes: 100 },
    { maxFiles: 10, maxFileBytes: 100, maxTotalFileBytes: 0 },
  ])("treats any zero local limit as disabling even empty file parts: %j", async limits => {
    await expect(fixture({ uploadLimits: limits }).send(new Blob([]))).rejects.toMatchObject({ code: "invalid-data" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("automatically normalizes circular objects", async () => {
    const input: Record<string, unknown> = {}; input.self = input;
    await fixture().send(input);
    expect(reports[0]).toMatchObject({ kind: "diagnostic", data: { type: "object", value: { self: { $ref: "#" } } } });
  });
  it("rejects oversized exact JSON and reserved multipart fields before networking", async () => {
    const client = fixture();
    await expect(client.send("x".repeat(64 * 1024))).rejects.toMatchObject({ code: "invalid-data" });
    const data = new FormData(); data.append("_relay_key", "host-input");
    await expect(client.send(data)).rejects.toMatchObject({ code: "invalid-data" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects oversized arrays before allocating their own-key lists", async () => {
    const ownKeys = vi.fn(() => { throw new Error("Array keys must not be enumerated"); });
    const data = new Proxy(Array(10_001).fill(0), { ownKeys });
    await expect(fixture().send(data)).rejects.toMatchObject({ code: "invalid-data" });
    expect(ownKeys).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it("normalizes errors and circular diagnostic objects without displaying UI", async () => {
    const data: Record<string, unknown> = { error: new Error("Checkout failed", { cause: new Error("Offline") }), password: "never-send" }; data.self = data;
    await fixture().send(data);
    expect(reports[0]).toMatchObject({ kind: "diagnostic", data: { type: "object", value: { error: { message: "Checkout failed", cause: { message: "Offline" } }, password: { $type: "redacted" }, self: { $ref: "#" } } } });
    expect(document.body.children).toHaveLength(1);
  });
  it.each([null, {}, { maxFiles: -1, maxFileBytes: 1, maxTotalFileBytes: 1 }, { maxFiles: 1, maxFileBytes: 1.5, maxTotalFileBytes: 1 }])("rejects invalid local upload limits during setup: %j", uploadLimits => {
    expect(() => fixture({ uploadLimits: uploadLimits as never })).toThrow(/uploadLimits/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("keeps retry identity on failure without retrying automatically", async () => {
    fetcher.mockRejectedValueOnce(new Error("private token must not escape"));
    const client = fixture(); let failed: RelaySendError | undefined;
    try { await client.send({ retry: true }); } catch (error) { failed = error as RelaySendError; }
    expect(failed).toBeInstanceOf(RelaySendError); expect(failed?.code).toBe("delivery"); expect(failed?.message).not.toContain("private token");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const receipt = await client.send({ retry: true }, { submissionId: failed!.submissionId });
    expect(receipt.submissionId).toBe(failed!.submissionId);
  });
  it.each([undefined, null, 42, "", " ", ".", "..", "a".repeat(129)])("rejects invalid relay IDs during initialization before networking: %s", relayId => {
    expect(() => fixture({ relayId: relayId as never })).toThrow(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects invalid retry IDs before networking", async () => {
    await expect(fixture().send({}, { submissionId: "bad" })).rejects.toMatchObject({ code: "invalid-options" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([".secret", null, new Set([".secret"]), { selector: ".secret" }])("requires privateSelectors to be an actual array: %j", privateSelectors => {
    expect(() => fixture({ privateSelectors: privateSelectors as never })).toThrow(/array/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("automatically handles errors while preserving ordinary JSON exactly", async () => {
    const client = fixture();
    await client.send(new Error("Normalized"));
    expect(reports[0]).toMatchObject({ kind: "diagnostic", data: { type: "error", value: { message: "Normalized" } } });
    await client.send({ secret: "Exact value" });
    expect(reports[1]).toMatchObject({ kind: "data", data: { secret: "Exact value" } });
  });
});

describe("independent cancellation and bounded work", () => {
  it("limits active sends to four and releases capacity after completion", async () => {
    const pending = deferred<Response>(); fetcher.mockImplementation(gated(pending.promise));
    const client = fixture({ screenshot: false }); const sends = Array.from({ length: 4 }, () => client.send({}));
    await expect(client.send({})).rejects.toMatchObject({ code: "busy" }); expect(fetcher).toHaveBeenCalledTimes(4);
    fetcher.mockImplementation(async (_url, init) => { const value = JSON.parse(init.body as string); return response({ receipt: { id: "accepted", submissionId: value.submissionId, receivedAt: "2026-11-30T00:00:00Z" } }); });
    pending.resolve(response({})); await Promise.all(sends);
    fetcher.mockImplementation(defaultFetch);
    await expect(client.send({})).resolves.toHaveProperty("id", "accepted");
  });
  it("cancels only its own send and retains its submission ID", async () => {
    const pending = deferred<Response>(); fetcher.mockImplementationOnce(gated(pending.promise));
    const client = fixture(); const controller = new AbortController();
    const first = client.send({}, { signal: controller.signal }); const rejected = expect(first).rejects.toMatchObject({ code: "cancelled", submissionId: expect.any(String) });
    await expect(client.send({})).resolves.toHaveProperty("id", "accepted");
    controller.abort(); pending.resolve(response({})); await rejected;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("cancels all active sends on destroy and rejects future sends", async () => {
    const pending = deferred<Response>(); fetcher.mockImplementation(gated(pending.promise));
    const client = fixture({ screenshot: false }); const first = client.send({}); const second = client.send({});
    const cancelled = [expect(first).rejects.toMatchObject({ code: "cancelled" }), expect(second).rejects.toMatchObject({ code: "cancelled" })];
    client.destroy(); client.destroy(); pending.resolve(response({})); await Promise.all(cancelled);
    await expect(client.send({})).rejects.toMatchObject({ code: "destroyed" }); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(() => client.setContext({})).toThrow(/destroyed/);
  });
  it("does not restore context if context inspection destroys the client", () => {
    const client = fixture();
    const context = new Proxy({ userId: "discarded" }, {
      ownKeys(target) { client.destroy(); return Reflect.ownKeys(target); },
    });
    expect(() => client.setContext(context)).toThrow(/destroyed/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("makes no request for an already-aborted signal and releases signal listeners", async () => {
    const controller = new AbortController(); controller.abort(); const remove = vi.spyOn(controller.signal, "removeEventListener");
    await expect(fixture().send({}, { signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
    expect(fetcher).not.toHaveBeenCalled(); expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
  it("preserves accepted receipts and releases capacity when signal removal throws", async () => {
    const signal = { aborted: false, addEventListener: vi.fn(), removeEventListener: vi.fn(() => { throw new Error("Removal failed"); }) } as unknown as AbortSignal;
    const client = fixture();
    for (let index = 0; index < 5; index++) await expect(client.send({}, { signal })).resolves.toHaveProperty("id", "accepted");
    expect(reports).toHaveLength(5); expect(signal.removeEventListener).toHaveBeenCalledTimes(5);
  });
  it("releases capacity when both signal registration and removal throw", async () => {
    const signal = {
      aborted: false,
      addEventListener() { throw new Error("Registration failed"); },
      removeEventListener() { throw new Error("Removal failed"); },
    } as unknown as AbortSignal;
    const client = fixture();
    for (let index = 0; index < 5; index++) await expect(client.send({}, { signal })).rejects.toMatchObject({ code: "invalid-options" });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(client.send({})).resolves.toHaveProperty("id", "accepted");
  });
  it("serializes screenshot work and includes queue waiting in the five-second limit", async () => {
    vi.useFakeTimers(); fetcher.mockImplementation(defaultFetch);
    const stuck = deferred<undefined>(); capture.mockReturnValue(stuck.promise);
    const client = fixture(); const first = client.send({}); const second = client.send({});
    await flush(); expect(capture).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_001); await Promise.all([first, second]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0); stuck.resolve(undefined);
  });
  it("continues text-only when capture fails and never permits local restrictions to be overridden", async () => {
    fetcher.mockImplementation(defaultFetch);
    capture.mockRejectedValue(new Error("capture failed"));
    await fixture().send({}); expect(capture).toHaveBeenCalledTimes(1);
    await fixture({ screenshot: false }).send({}, { screenshot: true });
    await fixture().send({}, { screenshot: false }); expect(capture).toHaveBeenCalledTimes(1);
  });
  it("snapshots screenshot restrictions before delivery", async () => {
    const pending = deferred<Response>(); fetcher.mockImplementationOnce(gated(pending.promise));
    const options = { screenshot: false }; const sending = fixture().send({}, options); options.screenshot = true;
    pending.resolve(response({})); await sending;
    expect(capture).not.toHaveBeenCalled();
  });
});

describe("optional replay hooks", () => {
  const provider = () => {
    const lease = { accepted: vi.fn(), cancel: vi.fn() };
    const attachment = { freeze: vi.fn(() => lease), detach: vi.fn() };
    const replay = { attach: vi.fn(() => attachment), clear: vi.fn(), destroy: vi.fn() };
    return { replay, attachment, lease };
  };
  it("shares the inferred stable app identity with replay and submission metadata", async () => {
    const browser = { location: new URL("https://shop.example.test:8443/account?private=value") };
    vi.stubGlobal("window", browser);
    const { replay } = provider();
    const client = fixture({ appId: undefined, replay });
    browser.location = new URL("https://other.example.test");
    await client.send({});
    expect(replay.attach).toHaveBeenCalledWith(expect.objectContaining({ appId: "https://shop.example.test:8443" }));
    expect(reports[0]!.app).toEqual({ id: "https://shop.example.test:8443" });
  });
  it("attaches local scope, replaces PNG and accepts media only after the event receipt", async () => {
    const { replay, attachment, lease } = provider();
    const client = fixture({ replay, privateSelectors: [".secret"] });
    expect(replay.attach).toHaveBeenCalledWith(expect.objectContaining({ teamId: "team", appId: "example.app", enabled: true, privateSelectors: [".secret"] }));
    fetcher.mockImplementationOnce(async (url, init) => { expect(lease.accepted).not.toHaveBeenCalled(); return defaultFetch(url, init); });
    const receipt = await client.send({});
    expect(attachment.freeze).toHaveBeenCalledWith(receipt.submissionId, false, true);
    expect(lease.accepted).toHaveBeenCalledWith(receipt); expect(lease.cancel).not.toHaveBeenCalled(); expect(capture).not.toHaveBeenCalled();
    client.clearContext(); client.setContext({ user: "new" }); expect(replay.clear).not.toHaveBeenCalled();
    client.destroy(); expect(attachment.detach).toHaveBeenCalledOnce(); expect(replay.destroy).not.toHaveBeenCalled();
  });
  it("freezes replay before reading context, diagnostics or input", async () => {
    const order: string[] = [];
    const { replay, attachment, lease } = provider();
    attachment.freeze.mockImplementationOnce(() => { order.push("freeze"); return lease; });
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth")!;
    Object.defineProperty(window, "innerWidth", { configurable: true, get() { order.push("diagnostics"); return 800; } });
    const input = new Proxy({ message: "before inspection" }, {
      ownKeys(target) { order.push("input"); return Reflect.ownKeys(target); },
    });
    try {
      await fixture({ replay }).send(input, { get context() { order.push("context"); return { userId: "before" }; } });
      expect(order[0]).toBe("freeze");
      expect(order).toContain("context"); expect(order).toContain("diagnostics"); expect(order).toContain("input");
      expect(lease.accepted).toHaveBeenCalledOnce();
    } finally { Object.defineProperty(window, "innerWidth", width); }
  });
  it.each(["JSON", "files", "context"] as const)("cancels the frozen lease on invalid %s without queueing delivery", async kind => {
    const { replay, attachment, lease } = provider();
    const client = fixture({ replay, uploadLimits: { maxFiles: 1, maxFileBytes: 1, maxTotalFileBytes: 1 } });
    const input = kind === "JSON" ? "x".repeat(64 * 1024) : kind === "files" ? new Blob(["too large"]) : {};
    await expect(client.send(input, kind === "context" ? { context: null as never } : {})).rejects.toMatchObject({ code: "invalid-data" });
    expect(attachment.freeze).toHaveBeenCalledOnce(); expect(lease.cancel).toHaveBeenCalledOnce();
    expect(lease.accepted).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled(); expect(capture).not.toHaveBeenCalled();
  });
  it("contains optional hook failures without falling back to PNG", async () => {
    const { replay, attachment, lease } = provider();
    replay.attach.mockImplementationOnce(() => { throw new Error("Unsupported recorder"); });
    await expect(fixture({ replay }).send({})).resolves.toHaveProperty("id", "accepted");
    attachment.freeze.mockImplementationOnce(() => { throw new Error("Freeze failed"); });
    const client = fixture({ replay }); await expect(client.send({})).resolves.toHaveProperty("id", "accepted");
    lease.accepted.mockImplementationOnce(() => { throw new Error("Queue failed"); });
    await expect(client.send({})).resolves.toHaveProperty("id", "accepted"); expect(capture).not.toHaveBeenCalled();
  });
  it("retains failed-send media for retry and preserves the screenshot privacy ceiling", async () => {
    const { replay, attachment, lease } = provider(); const client = fixture({ replay, screenshot: false });
    fetcher.mockRejectedValueOnce(new Error("offline"));
    let id = ""; try { await client.send({}); } catch (error) { id = (error as RelaySendError).submissionId; }
    expect(lease.cancel).not.toHaveBeenCalled(); expect(lease.accepted).not.toHaveBeenCalled();
    await client.send({}, { submissionId: id, screenshot: true });
    expect(attachment.freeze.mock.calls).toEqual([[id, false, false], [id, true, false]]);
    expect(replay.attach).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });
  it("cancels a frozen lease on explicit cancellation", async () => {
    const { replay, lease } = provider(); const pending = deferred<Response>(); fetcher.mockImplementationOnce(gated(pending.promise));
    const controller = new AbortController(); const sending = fixture({ replay }).send({}, { signal: controller.signal });
    controller.abort(); pending.resolve(response({})); await expect(sending).rejects.toMatchObject({ code: "cancelled" });
    expect(lease.cancel).toHaveBeenCalledOnce(); expect(lease.accepted).not.toHaveBeenCalled();
  });
});

describe("local collection inspection", () => {
  it("collects once before any upload ticket and keeps data available after delivery fails", async () => {
    const blob = new Blob(["png"], { type: "image/png" });
    capture.mockResolvedValue({ mimeType: "image/png", width: 20, height: 10, blob });
    const onCollected = vi.fn();
    fetcher.mockImplementationOnce(async url => { expect(onCollected).toHaveBeenCalledOnce(); expect(String(url)).toMatch(/\/uploads$/); throw new Error("offline"); });
    await expect(fixture().send({ message: "local value" }, { onCollected })).rejects.toMatchObject({ code: "delivery" });
    const json = onCollected.mock.calls[0]![0] as string;
    expect(onCollected.mock.calls[0]![1]).toBe(blob); expect(capture).toHaveBeenCalledOnce();
    expect(JSON.parse(json)).toMatchObject({ submission: { schemaVersion: 2, data: { message: "local value" }, screenshot: { mimeType: "image/png", width: 20, height: 10, byteSize: 3 } } });
    expect(JSON.parse(json).submission.screenshot).not.toHaveProperty("blob"); expect(JSON.parse(json).submission).not.toHaveProperty("uploadId");
    expect(json).not.toContain("pk_test"); expect(json).not.toContain("https://api.example.test"); expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each(["global-disabled", "send-disabled", "capture-failed", "replay"] as const)("omits the PNG observer argument when %s", async mode => {
    const onCollected = vi.fn();
    const replay = { attach: () => ({ freeze: () => ({ accepted() {}, cancel() {} }), detach() {} }), clear() {}, destroy() {} };
    capture.mockResolvedValue(mode === "capture-failed" ? undefined : { mimeType: "image/png", width: 20, height: 10, blob: new Blob(["png"]) });
    await fixture({ ...(mode === "global-disabled" ? { screenshot: false } : {}), ...(mode === "replay" ? { replay } : {}) }).send({}, {
      ...(mode === "send-disabled" ? { screenshot: false } : {}), onCollected,
    });
    expect(onCollected).toHaveBeenCalledOnce(); expect(onCollected.mock.calls[0]![1]).toBeUndefined();
    expect(JSON.parse(onCollected.mock.calls[0]![0]).submission).not.toHaveProperty("screenshot");
    expect(capture).toHaveBeenCalledTimes(mode === "capture-failed" ? 1 : 0);
  });
  it.each(["throw", "reject"] as const)("contains a %s observer receiving the actual PNG without changing delivery", async mode => {
    const blob = new Blob(["png"], { type: "image/png" });
    capture.mockResolvedValue({ mimeType: "image/png", width: 20, height: 10, blob });
    const onCollected = vi.fn((_json: string, screenshot?: Blob) => {
      expect(screenshot).toBe(blob);
      if (mode === "throw") throw new Error("Image viewer failed");
      return Promise.reject(new Error("Image viewer failed"));
    });
    await expect(fixture().send({}, { onCollected })).resolves.toHaveProperty("id", "accepted");
    expect(onCollected).toHaveBeenCalledOnce(); expect(onCollected.mock.calls[0]![1]).toBe(blob); expect(capture).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce(); expect(reports[0]!.screenshot).toEqual({ mimeType: "image/png", width: 20, height: 10, byteSize: 3 });
  });
  it("describes ordered multipart fields and files without changing binary delivery", async () => {
    const form = new FormData(); form.append("topic", "one"); form.append("topic", "two");
    form.append("attachment", new File(["BINARY-MUST-STAY-PRIVATE"], "note.txt", { type: "text/plain" }));
    const onCollected = vi.fn(); await fixture().send(form, { screenshot: false, onCollected });
    const json = onCollected.mock.calls[0]![0] as string;
    expect(JSON.parse(json).formData).toEqual([{ name: "topic", value: "one" }, { name: "topic", value: "two" }, { name: "attachment", file: { name: "note.txt", mimeType: "text/plain", byteSize: 24 } }]);
    expect(JSON.parse(json).submission).not.toHaveProperty("data"); expect(json).not.toContain("BINARY-MUST-STAY-PRIVATE"); expect(json).not.toContain("_relay_metadata");
    expect(multiparts[0]!.getAll("topic")).toEqual(["one", "two"]); expect(multiparts[0]!.get("attachment")).toMatchObject({ name: "note.txt", size: 24 });
    expect(form.has("_relay_metadata")).toBe(false);
  });
  it("keeps inspected JSON and source mutations separate from the real submission", async () => {
    const data = { message: "before" }; const context = { userId: "before" }; const client = fixture({ context });
    await client.send(data, { screenshot: false, onCollected(json) {
      const preview = JSON.parse(json); preview.submission.data.message = "preview mutation"; preview.submission.context.userId = "preview mutation";
      data.message = "source mutation"; context.userId = "source mutation"; client.setContext({ userId: "next" });
    } });
    expect(reports[0]).toMatchObject({ data: { message: "before" }, context: { userId: "before" } });
  });
  it.each(["throw", "reject", "pending"] as const)("contains a %s observer without awaiting it", async mode => {
    const onCollected = vi.fn(() => {
      if (mode === "throw") throw new Error("Viewer failed");
      return mode === "reject" ? Promise.reject(new Error("Viewer failed")) : new Promise<void>(() => {});
    });
    await expect(fixture().send({}, { screenshot: false, onCollected })).resolves.toHaveProperty("id", "accepted");
    expect(onCollected).toHaveBeenCalledOnce(); expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each(["abort", "destroy"] as const)("rechecks %s requested by the observer before any request", async action => {
    const blob = new Blob(["png"], { type: "image/png" });
    capture.mockResolvedValue({ mimeType: "image/png", width: 20, height: 10, blob });
    const controller = new AbortController(); const client = fixture(); const onCollected = vi.fn((_json: string, _screenshot?: Blob) => { if (action === "abort") controller.abort(); else client.destroy(); });
    await expect(client.send({}, { signal: controller.signal, onCollected })).rejects.toMatchObject({ code: "cancelled" });
    expect(onCollected).toHaveBeenCalledOnce(); expect(onCollected.mock.calls[0]![1]).toBe(blob); expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not inspect invalid files or an oversized screenshot before validation", async () => {
    const onCollected = vi.fn();
    await expect(fixture({ uploadLimits: { maxFiles: 0, maxFileBytes: 0, maxTotalFileBytes: 0 } }).send(new Blob(["file"]), { onCollected })).rejects.toMatchObject({ code: "invalid-data" });
    capture.mockResolvedValue({ mimeType: "image/png", width: 20, height: 10, blob: { size: 8 * 1024 * 1024 + 1 } as Blob });
    await expect(fixture().send({}, { onCollected })).rejects.toMatchObject({ code: "screenshot-too-large" });
    expect(onCollected).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it("validates the metadata including the screenshot descriptor before collection or a ticket", async () => {
    let baseline = "";
    await fixture({ appVersion: "" }).send({}, { screenshot: false, onCollected(json) { baseline = JSON.stringify(JSON.parse(json).submission); } });
    fetcher.mockClear();
    const onCollected = vi.fn(); capture.mockResolvedValue({ mimeType: "image/png", width: 20, height: 10, blob: new Blob(["png"], { type: "image/png" }) });
    await expect(fixture({ appVersion: "x".repeat(128 * 1024 - new TextEncoder().encode(baseline).length - 1) }).send({}, { onCollected })).rejects.toMatchObject({ code: "invalid-data" });
    expect(onCollected).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([null, true, "viewer", {}])("rejects a nonfunction observer before collection/network: %j", onCollected => {
    return expect(fixture().send({}, { onCollected: onCollected as never })).rejects.toMatchObject({ code: "invalid-options" }).then(() => { expect(fetcher).not.toHaveBeenCalled(); });
  });
  it("collects each explicit retry once with its retained submission ID", async () => {
    const client = fixture(); const onCollected = vi.fn(); fetcher.mockRejectedValueOnce(new Error("offline"));
    let id = ""; try { await client.send({}, { screenshot: false, onCollected }); } catch (error) { id = (error as RelaySendError).submissionId; }
    await client.send({}, { submissionId: id, screenshot: false, onCollected });
    expect(onCollected).toHaveBeenCalledTimes(2);
    expect(onCollected.mock.calls.map(([json]) => JSON.parse(json).submission.submissionId)).toEqual([id, id]);
  });
});
