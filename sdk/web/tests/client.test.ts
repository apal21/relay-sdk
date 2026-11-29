// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFeedback } from "../src/index";
import { captureViewport } from "../src/capture";
import type { FeedbackReport, SubmissionHandler } from "../src/types";

vi.mock("../src/capture", () => ({ captureViewport: vi.fn() }));

const capture = vi.mocked(captureViewport);
const clients: ReturnType<typeof createFeedback>[] = [];
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function client(options: Parameters<typeof createFeedback>[0]) {
  const value = createFeedback(options);
  clients.push(value);
  return value;
}
function ui() {
  const host = document.querySelector<HTMLElement>("[data-feedback-sdk]");
  if (!host?.shadowRoot) throw new Error("Feedback UI was not mounted");
  return host.shadowRoot;
}
function message(value: string) {
  const textarea = ui().querySelector("textarea")!;
  textarea.value = value;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}
function submit() {
  ui().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}
function shortcut(init: KeyboardEventInit = {}, target: EventTarget = document) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "h", ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ...init }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  capture.mockReset().mockResolvedValue(undefined);
  document.body.innerHTML = "<button id='prior'>Existing control</button>";
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
  URL.createObjectURL = vi.fn(() => "blob:feedback-test");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { clients.splice(0).forEach(value => value.destroy()); vi.useRealTimers(); vi.unstubAllGlobals(); });

const service = { baseUrl: "https://api.example.test", projectId: "project", triggerId: "form", publishableKey: "pk_example" };
const settings = (changes = {}) => ({ schemaVersion: 1, type: "form", enabled: true, screenshotEnabled: false, shakeEnabled: false, shortcut: null, ...changes });
const configured = (value: unknown) => ({ ok: true, json: async () => value, text: async () => JSON.stringify(value) }) as Response;

describe("backend configuration", () => {
  it("loads automatically, coalesces refresh/open and installs only the server shortcut", async () => {
    const pending = deferred<Response>();
    const fetcher = vi.fn().mockReturnValue(pending.promise); vi.stubGlobal("fetch", fetcher);
    const instance = client({ appId: "app", remoteConfiguration: service, shortcut: { key: "h", ctrl: true, alt: true }, onSubmit: async () => {} });
    const refreshing = instance.refreshConfiguration(); const opening = instance.open();
    shortcut(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]).toMatchObject(["https://api.example.test/v1/sdk/projects/project/triggers/form", { method: "GET", headers: { "X-Feedback-Key": "pk_example" }, credentials: "omit", redirect: "error", cache: "no-store" }]);
    pending.resolve(configured(settings({ shortcut: { key: "j", ctrl: true, alt: true } })));
    await refreshing; await opening;
    expect(capture).not.toHaveBeenCalled(); instance.close();
    shortcut(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    shortcut({ key: "j" }); await flush();
    expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
    expect(() => instance.setShortcut({ key: "h", ctrl: true })).toThrow(/backend/);
  });

  it("rejects disabled forms without capture or a submission request", async () => {
    const fetcher = vi.fn().mockResolvedValue(configured(settings({ enabled: false, screenshotEnabled: true, shortcut: { key: "h", ctrl: true } })));
    vi.stubGlobal("fetch", fetcher);
    const instance = client({ appId: "app", delivery: service });
    await expect(instance.open()).rejects.toThrow(/disabled/);
    expect(capture).not.toHaveBeenCalled(); expect(fetcher).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it.each([{}, settings({ schemaVersion: 2 }), settings({ enabled: "true" }), settings({ shortcut: { key: "h" } })])("fails closed on malformed settings and can retry", async invalid => {
    const fetcher = vi.fn().mockResolvedValueOnce(configured(invalid)).mockResolvedValue(configured(settings()));
    vi.stubGlobal("fetch", fetcher);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit: async () => {} });
    await expect(instance.refreshConfiguration()).rejects.toThrow();
    expect(capture).not.toHaveBeenCalled(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    await instance.refreshConfiguration(); await instance.open();
    expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
  });

  it.each(["close", "destroy"] as const)("ignores a late configuration result after %s", async action => {
    const pending = deferred<Response>(); const fetcher = vi.fn().mockReturnValue(pending.promise); vi.stubGlobal("fetch", fetcher);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit: async () => {} });
    const opening = instance.open(); const refresh = instance.refreshConfiguration().catch(() => {});
    instance[action]();
    pending.resolve(configured(settings({ screenshotEnabled: true, shortcut: { key: "h", ctrl: true, alt: true } })));
    await opening; await refresh;
    expect(capture).not.toHaveBeenCalled(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    if (action === "destroy") {
      shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
      await expect(instance.refreshConfiguration()).rejects.toThrow(/destroy/);
    }
  });

  it("applies revocation to an active draft and retains the last valid settings on a failed refresh", async () => {
    const image = { blob: new Blob(["png"]), mimeType: "image/png" as const, width: 20, height: 10, byteSize: 3 };
    capture.mockResolvedValue(image);
    const fetcher = vi.fn().mockResolvedValueOnce(configured(settings({ screenshotEnabled: true })))
      .mockResolvedValueOnce(configured(settings())).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(configured(settings({ enabled: false })));
    vi.stubGlobal("fetch", fetcher);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit: async () => {} });
    await instance.open(); expect(ui().querySelector("img")).not.toBeNull();
    await instance.refreshConfiguration(); expect(ui().querySelector("img")).toBeNull();
    instance.setScreenshotEnabled(true); instance.close();
    await expect(instance.refreshConfiguration()).rejects.toThrow(/offline/);
    await instance.open(); expect(capture).toHaveBeenCalledTimes(1);
    await instance.refreshConfiguration(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    await expect(instance.open()).rejects.toThrow(/disabled/);
  });

  it("never lets the backend override a host screenshot restriction", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings({ screenshotEnabled: true }))));
    const instance = client({ appId: "app", remoteConfiguration: service, screenshot: false, onSubmit: async () => {} });
    await instance.open(); expect(capture).not.toHaveBeenCalled();
    instance.close(); instance.setScreenshotEnabled(true);
    await instance.open({ screenshot: false }); expect(capture).not.toHaveBeenCalled();
  });

  it.each([
    ["open", "form", true], ["open", "form", false],
    ["invoke", "form", true], ["invoke", "form", false],
    ["invoke", "event", true], ["invoke", "event", false],
  ] as const)("keeps capture disabled for pending %s/%s, initially enabled: %s", async (method, type, initiallyEnabled) => {
    const pending = deferred<Response>(); vi.stubGlobal("fetch", vi.fn().mockReturnValue(pending.promise));
    const image = { blob: new Blob(["png"]), mimeType: "image/png" as const, width: 20, height: 10, byteSize: 3 };
    capture.mockResolvedValue(image);
    const reports: FeedbackReport[] = [];
    const instance = client({ appId: "app", remoteConfiguration: service, screenshot: initiallyEnabled, onSubmit: async report => { reports.push(report); } });
    const opening = method === "open" ? instance.open() : instance.invoke("attached");
    if (initiallyEnabled) instance.setScreenshotEnabled(false);
    instance.setScreenshotEnabled(true);
    pending.resolve(configured(settings({ type, screenshotEnabled: true })));
    await opening;
    if (type === "form") { message("Text only"); submit(); await flush(); }
    expect(capture).not.toHaveBeenCalled();
    expect(reports).toHaveLength(1); expect(reports[0].screenshot).toBeUndefined();
    instance.close();
    await instance.invoke("next");
    expect(capture).toHaveBeenCalledTimes(1);
  });
});

describe("trigger invocation", () => {
  it("keeps the invocation signal active for the form lifetime and releases it on close", async () => {
    const pending = deferred<void>();
    const onSubmit = vi.fn<SubmissionHandler>(async () => pending.promise);
    const instance = client({ appId: "app", screenshot: false, onSubmit });
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    await instance.invoke("attached", { signal: controller.signal });
    message("Pending feedback"); submit(); await flush();
    controller.abort();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    expect(onSubmit.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    await instance.open();
    pending.resolve(); await flush();
    expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
  });

  it("does not leave the client busy after an invalid invocation signal", async () => {
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {} });
    await expect(instance.invoke("invalid", { signal: {} as AbortSignal })).rejects.toThrow();
    await expect(instance.invoke("valid")).resolves.toEqual({ status: "presented" });
  });

  it("preserves a new form opened by an event cancellation callback during a type change", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(configured(settings({ type: "event" }))).mockResolvedValue(configured(settings())));
    const pending = deferred<void>(); let replacement: Promise<void> | undefined;
    const onSubmit = vi.fn<SubmissionHandler>(async (_, { signal }) => {
      signal.addEventListener("abort", () => { replacement = instance.open(); }, { once: true });
      await pending.promise;
    });
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit });
    const invocation = instance.invoke("event");
    const cancelled = expect(invocation).rejects.toThrow(/cancelled/);
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await instance.refreshConfiguration(); await replacement;
    expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
    pending.resolve(); await cancelled;
  });

  it("submits event data without UI and awaits the asynchronous handler", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings({ type: "event" }))));
    const accepted = deferred<void>();
    const onSubmit = vi.fn<SubmissionHandler>(async () => accepted.promise);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit });
    const input: Record<string, unknown> = { value: 42 }; input.self = input;
    const context = { screen: "before" };
    const pending = instance.invoke(input, { context });
    input.value = 0; context.screen = "after";
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ type: "event", message: "", context: { screen: "before" }, data: { type: "object", value: { value: 42, self: { $ref: "#" } } } });
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull(); expect(capture).not.toHaveBeenCalled();
    await expect(instance.invoke("second")).rejects.toThrow(/progress/);
    accepted.resolve();
    await expect(pending).resolves.toMatchObject({ status: "submitted", reportId: onSubmit.mock.calls[0]![0].id });
  });

  it("attaches data to a form and protects it from callback mutations across retries", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings())));
    const onSubmit = vi.fn<SubmissionHandler>().mockImplementationOnce(async report => {
      (report.data!.value as Record<string, unknown>).value = 0; throw new Error("retry");
    }).mockResolvedValue(undefined);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit });
    await expect(instance.invoke({ value: 42 })).resolves.toEqual({ status: "presented" });
    message("Include these details"); submit(); await flush(); submit(); await flush();
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ type: "form", message: "Include these details", data: { value: { value: 42 } } });
    expect(onSubmit.mock.calls[1]![0].id).toBe(onSubmit.mock.calls[0]![0].id);
  });

  it("does not report presentation when a form invocation is closed during capture", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings({ screenshotEnabled: true }))));
    const image = deferred<Awaited<ReturnType<typeof captureViewport>>>(); capture.mockReturnValue(image.promise);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit: async () => {} });
    const pending = instance.invoke("attached");
    const cancelled = expect(pending).rejects.toThrow(/cancelled/);
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1));
    instance.close(); await cancelled;
    image.resolve({ blob: new Blob(["png"]), mimeType: "image/png", width: 10, height: 10, byteSize: 3 });
    await flush();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("uses GET and POST on the same URL and returns a retryable report ID after failure", async () => {
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      if (init.method === "GET") return configured(settings({ type: "event" }));
      const report = JSON.parse(init.body as string);
      return { ok: true, json: async () => ({ receipt: { eventId: "accepted", reportId: report.id, receivedAt: "2026-11-29T00:00:00Z" } }) } as Response;
    });
    vi.stubGlobal("fetch", fetcher);
    const instance = client({ appId: "app", delivery: service });
    const result = await instance.invoke(new Error("problem"));
    expect(result.status).toBe("submitted");
    expect(fetcher.mock.calls[0]![0]).toBe(fetcher.mock.calls[1]![0]);
    expect(JSON.parse(fetcher.mock.calls[1]![1].body as string)).toMatchObject({ type: "event", data: { type: "error", value: { message: "problem" } } });
    const id = "8d81e8dd-5df6-43c6-a420-170ed02e8000";
    fetcher.mockRejectedValueOnce(new Error("private token must not escape"));
    await expect(instance.invoke("retry", { reportId: id })).rejects.toMatchObject({ reportId: id, message: expect.not.stringContaining("private token") });
    await expect(instance.invoke("retry", { reportId: id })).resolves.toMatchObject({ status: "submitted", reportId: id });
  });

  it("requires backend permission for event screenshots and continues after capture failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings({ type: "event", screenshotEnabled: true }))));
    capture.mockRejectedValue(new Error("capture unavailable"));
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", remoteConfiguration: service, screenshot: false, onSubmit });
    await instance.invoke(new Error("first")); expect(capture).not.toHaveBeenCalled();
    instance.setScreenshotEnabled(true); await instance.invoke(new Error("second"));
    expect(capture).toHaveBeenCalledTimes(1); expect(onSubmit.mock.calls[1]![0].screenshot).toBeUndefined();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("drops an in-flight event image when backend capture is disabled", async () => {
    const image = deferred<Awaited<ReturnType<typeof captureViewport>>>(); capture.mockReturnValue(image.promise);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(configured(settings({ type: "event", screenshotEnabled: true }))).mockResolvedValue(configured(settings({ type: "event" }))));
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit });
    const pending = instance.invoke("capture this");
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1));
    await instance.refreshConfiguration();
    expect(capture.mock.calls[0]![0].signal.aborted).toBe(true);
    image.resolve({ blob: new Blob(["png"]), mimeType: "image/png", width: 10, height: 10, byteSize: 3 });
    await pending; expect(onSubmit.mock.calls[0]![0].screenshot).toBeUndefined();
  });

  it.each(["close", "destroy"] as const)("cancels event delivery on %s and ignores a late handler result", async action => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings({ type: "event" }))));
    const accepted = deferred<void>(); const onSubmit = vi.fn<SubmissionHandler>(async () => accepted.promise);
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit });
    const pending = instance.invoke("pending");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    instance[action](); expect(onSubmit.mock.calls[0]![1].signal.aborted).toBe(true);
    accepted.resolve(); await expect(pending).rejects.toThrow(/cancelled/);
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("does not invoke a pre-aborted input or unsupported trigger type", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(configured(settings({ type: "workflow" }))));
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", remoteConfiguration: service, onSubmit });
    await expect(instance.invoke("unsupported")).rejects.toThrow(/configuration/);
    const controller = new AbortController(); controller.abort();
    await expect(instance.invoke("aborted", { signal: controller.signal })).rejects.toThrow(/cancelled/);
    expect(onSubmit).not.toHaveBeenCalled(); expect(capture).not.toHaveBeenCalled();
  });
});

describe("feedback lifecycle", () => {
  it.each(["close", "destroy"] as const)("does not present after an optional diagnostic getter calls %s", async action => {
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {} });
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockImplementationOnce(() => { instance[action](); return 4; }).mockReturnValue(4);
    await instance.open();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    if (action === "close") {
      await instance.open();
      expect(document.querySelectorAll("[data-feedback-sdk]")).toHaveLength(1);
    } else await expect(instance.open()).rejects.toThrow(/destroy/i);
  });

  it("reuses an opening when a diagnostic getter reenters open", async () => {
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {} });
    let nested: Promise<void> | undefined;
    const getter = vi.spyOn(navigator, "hardwareConcurrency", "get").mockImplementationOnce(() => { nested = instance.open(); return 4; });
    await instance.open(); await nested;
    expect(getter).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[data-feedback-sdk]")).toHaveLength(1);
  });

  it("does not poison a new draft opened by a diagnostic getter after closing its pending draft", async () => {
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {} });
    let nested: Promise<void> | undefined;
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockImplementationOnce(() => { instance.close(); nested = instance.open(); return 4; }).mockReturnValue(8);
    await instance.open(); await nested;
    expect(document.querySelectorAll("[data-feedback-sdk]")).toHaveLength(1);
  });

  it("opens normally when an optional browser diagnostic getter throws", async () => {
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockImplementation(() => { throw new Error("Unavailable"); });
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", screenshot: false, onSubmit });
    await instance.open(); message("Text still works"); submit(); await flush();
    expect(onSubmit.mock.calls[0]![0].device).not.toHaveProperty("hardwareConcurrency");
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("keeps opening diagnostics detached from browser and failed host mutations across retries", async () => {
    const previous = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const visual = { width: 320, height: 200, scale: 1.5, offsetLeft: 3, offsetTop: 4 };
    Object.defineProperty(window, "visualViewport", { configurable: true, value: visual });
    let cores = 4;
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockImplementation(() => cores);
    const onSubmit = vi.fn<SubmissionHandler>().mockImplementationOnce(async report => {
      expect(report.device.hardwareConcurrency).toBe(4);
      expect(report.device.visualViewport).toEqual({ width: 320, height: 200, scale: 1.5, offsetLeft: 3, offsetTop: 4 });
      report.device.visualViewport!.height = 1;
      report.device.viewport.width = 1;
      report.device.hardwareConcurrency = 99;
      throw new Error("Retry");
    }).mockResolvedValue(undefined);
    const instance = client({ appId: "app", screenshot: false, onSubmit });
    try {
      await instance.open();
      const openingWidth = innerWidth;
      visual.width = 10; visual.height = 10; cores = 32;
      message("Keep the opening snapshot"); submit(); await flush(); submit(); await flush();
      const retried = onSubmit.mock.calls[1]![0];
      expect(retried.id).toBe(onSubmit.mock.calls[0]![0].id);
      expect(retried.device.hardwareConcurrency).toBe(4);
      expect(retried.device.viewport.width).toBe(openingWidth);
      expect(retried.device.visualViewport).toEqual({ width: 320, height: 200, scale: 1.5, offsetLeft: 3, offsetTop: 4 });
    } finally {
      if (previous) Object.defineProperty(window, "visualViewport", previous); else Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it("keeps an oversized delivery draft editable and permits image removal before submission", async () => {
    capture.mockResolvedValue({ blob: { size: 8 * 1024 * 1024 + 1 } as Blob, mimeType: "image/png", width: 20, height: 10, byteSize: 8 * 1024 * 1024 + 1 });
    const fetcher = vi.fn(async (_url: unknown, init: RequestInit) => {
      if (init.method === "GET") return configured(settings({ screenshotEnabled: true }));
      const report = JSON.parse(init.body as string);
      return { ok: true, json: async () => ({ receipt: { eventId: "accepted", reportId: report.id, receivedAt: "2026-11-28T00:00:00Z" } }) } as Response;
    });
    const previous = globalThis.fetch; globalThis.fetch = fetcher as typeof fetch;
    try {
      const instance = client({ appId: "app", delivery: { baseUrl: "https://api.example.test", projectId: "project", triggerId: "form", publishableKey: "pk_example" } });
      await instance.open(); message("Keep this draft"); submit(); await flush();
      expect(ui().textContent).toContain("Screenshot exceeds 8 MiB. Remove it and try again.");
      expect(ui().querySelector("textarea")?.disabled).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1); // Configuration only; no upload/event for the oversized image.
      ui().querySelector<HTMLButtonElement>("figcaption button")!.click(); submit();
      await vi.waitFor(() => expect(document.querySelector("[data-feedback-sdk]")).toBeNull());
      const body = JSON.parse(fetcher.mock.calls[1]![1].body as string);
      expect(body.message).toBe("Keep this draft"); expect(body.screenshot).toBeUndefined();
    } finally { globalThis.fetch = previous; }
  });

  it("rejects missing application identity or submission handler", () => {
    expect(() => createFeedback({ appId: "", onSubmit: async () => {} })).toThrow();
    expect(() => createFeedback({ appId: "app" } as Parameters<typeof createFeedback>[0])).toThrow();
  });

  it("presents one accessible form and snapshots replacement context", async () => {
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const configured = { ignored: true };
    const supplied = { account: { id: "before" }, list: [1, 2] };
    const instance = client({ appId: "example.app", onSubmit, context: configured, screenshot: false });
    const opening = instance.open({ context: supplied });
    supplied.account.id = "after";
    supplied.list.push(3);
    await opening;
    await instance.open();
    expect(document.querySelectorAll("[data-feedback-sdk]")).toHaveLength(1);
    expect(ui().querySelector("dialog[open]")).not.toBeNull();
    expect(ui().querySelector("textarea")?.labels?.length).toBeGreaterThan(0);
    message("  The button is broken  ");
    submit();
    await flush();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      message: "The button is broken", app: { id: "example.app" },
      sdk: { platform: "web", version: "0.1.0" },
      context: { account: { id: "before" }, list: [1, 2] }, trigger: "code",
    });
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("ignores blank/repeated submission and retains draft ID on retry", async () => {
    const attempt = deferred<void>();
    const onSubmit = vi.fn<SubmissionHandler>().mockImplementationOnce(() => attempt.promise).mockResolvedValue(undefined);
    const instance = client({ appId: "app", onSubmit, screenshot: false });
    await instance.open();
    message("   "); submit(); await flush();
    expect(onSubmit).not.toHaveBeenCalled();
    message("Something failed"); submit(); submit(); await flush();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const id = onSubmit.mock.calls[0]![0].id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(ui().querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(true);
    attempt.reject(new Error("Local retry test")); await flush();
    expect(ui().textContent).toMatch(/try|retry|failed|could not/i);
    expect(ui().querySelector("textarea")?.value).toBe("Something failed");
    submit(); await flush();
    expect(onSubmit.mock.calls[1]![0].id).toBe(id);
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    await instance.open(); message("New draft"); submit(); await flush();
    expect(onSubmit.mock.calls[2]![0].id).not.toBe(id);
  });

  it("does not signal cancellation after a successful submission", async () => {
    const onAbort = vi.fn();
    let signal: AbortSignal | undefined;
    const instance = client({
      appId: "app", screenshot: false,
      onSubmit: async (_report, options) => {
        signal = options.signal;
        signal.addEventListener("abort", onAbort);
      },
    });
    await instance.open(); message("Accepted"); submit(); await flush();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    expect(signal?.aborted).toBe(false);
    expect(onAbort).not.toHaveBeenCalled();
    instance.destroy();
    expect(onAbort).not.toHaveBeenCalled();
  });

  it("aborts the host callback on Close and ignores its late resolution", async () => {
    const pending = deferred<void>();
    const onAbort = vi.fn();
    const onSubmit = vi.fn<SubmissionHandler>((_report, { signal }) => {
      signal.addEventListener("abort", onAbort);
      return pending.promise;
    });
    const instance = client({ appId: "app", onSubmit, screenshot: false });
    await instance.open(); message("Pending"); submit(); await flush();
    const signal = onSubmit.mock.calls[0]![1].signal;
    expect(signal.aborted).toBe(false);
    instance.close();
    expect(signal.aborted).toBe(true);
    expect(onAbort).toHaveBeenCalledTimes(1);
    await instance.open();
    pending.resolve(); await flush();
    expect(ui().querySelector("textarea")?.value).toBe("");
  });

  it("cannot reopen from an abort handler during destruction", async () => {
    let reopened: Promise<void> | undefined;
    let instance: ReturnType<typeof createFeedback>;
    instance = client({ appId: "app", screenshot: false, onSubmit: (_report, { signal }) => {
      signal.addEventListener("abort", () => { reopened = instance.open(); void reopened.catch(() => {}); });
      return new Promise(() => {});
    } });
    await instance.open(); message("Pending"); submit();
    instance.destroy();
    await expect(reopened).rejects.toThrow(/destroy/i);
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it.each(["close", "destroy"] as const)("does not orphan a modal when host focus handlers call %s during presentation", async (action) => {
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {} });
    document.addEventListener("focusin", () => instance[action](), { once: true });
    await instance.open();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    instance.destroy();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("ignores a stale form's Close event after another draft opens", async () => {
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {} });
    await instance.open();
    const oldClose = ui().querySelector<HTMLButtonElement>("button[aria-label=Close]")!;
    instance.close();
    await instance.open();
    oldClose.click();
    expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
  });

  it("applies screenshot disabling from a host focus handler during mounting", async () => {
    capture.mockResolvedValue({ blob: new Blob(["png"], { type: "image/png" }), mimeType: "image/png", width: 20, height: 10, byteSize: 3 });
    const instance = client({ appId: "app", onSubmit: async () => {} });
    document.addEventListener("focusin", () => instance.setScreenshotEnabled(false), { once: true });
    await instance.open();
    expect(ui().querySelector("img")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:feedback-test");
  });

  it("does not start host submission after reentrant closure while disabling the form", async () => {
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", screenshot: false, onSubmit });
    await instance.open(); message("Canceled before delivery");
    // Native blur callbacks run synchronously when disabling a focused field.
    Object.defineProperty(ui().querySelector("textarea")!, "disabled", { set: () => instance.close() });
    submit(); await flush();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("supports context replacement/clearing and global screenshot disablement", async () => {
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", onSubmit, context: { old: true }, screenshot: false });
    instance.setContext({ replacement: true });
    await instance.open({ screenshot: true }); message("First"); submit(); await flush();
    expect(capture).not.toHaveBeenCalled();
    expect(onSubmit.mock.calls[0]?.[0].context).toEqual({ replacement: true });
    instance.clearContext();
    instance.setScreenshotEnabled(true);
    await instance.open({ screenshot: false }); message("Second"); submit(); await flush();
    expect(capture).not.toHaveBeenCalled();
    expect(onSubmit.mock.calls[1]?.[0].context).toEqual({});
  });

  it("removes screenshot bytes and revokes preview object URLs", async () => {
    capture.mockResolvedValue({ blob: new Blob(["png"], { type: "image/png" }), mimeType: "image/png", width: 20, height: 10, byteSize: 3 });
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", onSubmit });
    await instance.open();
    const remove = Array.from(ui().querySelectorAll("button")).find(button => /remove/i.test(button.textContent ?? ""));
    expect(remove).toBeDefined();
    remove!.click(); message("Without image"); submit(); await flush();
    expect(onSubmit.mock.calls[0]?.[0].screenshot).toBeUndefined();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:feedback-test");
  });

  it("disables the owning client's preview without changing another client's draft", async () => {
    capture.mockResolvedValue({ blob: new Blob(["png"], { type: "image/png" }), mimeType: "image/png", width: 20, height: 10, byteSize: 3 });
    const first = client({ appId: "first", onSubmit: async () => {} });
    const second = client({ appId: "second", onSubmit: async () => {} });
    await first.open(); await second.open();
    const hosts = Array.from(document.querySelectorAll<HTMLElement>("[data-feedback-sdk]"));
    expect(hosts[0]!.shadowRoot!.querySelector("img")).not.toBeNull();
    expect(hosts[1]!.shadowRoot!.querySelector("img")).not.toBeNull();
    first.setScreenshotEnabled(false);
    expect(hosts[0]!.shadowRoot!.querySelector("img")).toBeNull();
    expect(hosts[1]!.shadowRoot!.querySelector("img")).not.toBeNull();
  });

  it("closes during capture without mounting late results", async () => {
    const pending = deferred<Awaited<ReturnType<typeof captureViewport>>>();
    capture.mockReturnValue(pending.promise);
    const instance = client({ appId: "app", onSubmit: async () => {} });
    const opening = instance.open(); await flush();
    instance.close();
    pending.resolve(undefined);
    await opening;
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
  });

  it("still presents a text-only draft when screenshot collection is disabled during capture", async () => {
    capture.mockImplementation(({ signal }) => new Promise(resolve => {
      if (signal.aborted) resolve(undefined);
      else signal.addEventListener("abort", () => resolve(undefined), { once: true });
    }));
    const instance = client({ appId: "app", onSubmit: async () => {} });
    const opening = instance.open(); await flush();
    instance.setScreenshotEnabled(false);
    await opening;
    expect(ui().querySelector("textarea")).not.toBeNull();
    expect(ui().querySelector("img")).toBeNull();
  });

  it("does not leak non-allowlisted web diagnostics", async () => {
    const onSubmit = vi.fn<SubmissionHandler>(async () => {});
    const instance = client({ appId: "app", onSubmit, screenshot: false });
    await instance.open(); message("Report"); submit(); await flush();
    const device = onSubmit.mock.calls[0]?.[0].device;
    expect(Object.keys(device).every(key => ["viewport", "language", "userAgent", "online", "hardwareConcurrency", "deviceMemoryGiB", "maxTouchPoints", "screenWidth", "screenHeight", "screenAvailableWidth", "screenAvailableHeight", "colorDepth", "appearance", "reducedMotion", "contrast", "forcedColors", "pointer", "hover", "layoutDirection", "visualViewport", "secureContext", "crossOriginIsolated", "networkEffectiveType", "networkRttMs", "networkDownlinkMbps", "networkSaveData"].includes(key))).toBe(true);
    expect(device).not.toHaveProperty("url");
    expect(device).not.toHaveProperty("timezone");
    expect(device).not.toHaveProperty("batteryLevel");
    expect(device).not.toHaveProperty("networkType");
  });

  it("restores focus to the invoking control inside an existing open shadow root", async () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const button = document.createElement("button"); button.textContent = "App feedback control";
    shadow.append(button); document.body.append(host); button.focus();
    expect(shadow.activeElement).toBe(button);
    const instance = client({ appId: "app", onSubmit: async () => {}, screenshot: false });
    await instance.open();
    instance.close();
    expect(shadow.activeElement).toBe(button);
  });
});

describe("opt-in keyboard shortcut", () => {
  it("ignores unspecified, repeated, composing, editable, and mismatched keys", async () => {
    const instance = client({ appId: "app", onSubmit: async () => {}, screenshot: false });
    shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    instance.setShortcut({ key: "h", ctrl: true, alt: true });
    shortcut({ repeat: true });
    shortcut({ isComposing: true });
    shortcut({ shiftKey: true });
    shortcut({ key: "x" });
    const input = document.createElement("input"); document.body.append(input); shortcut({}, input);
    const editor = document.createElement("div"); editor.setAttribute("contenteditable", "true");
    const child = document.createElement("span"); editor.append(child); document.body.append(editor); shortcut({}, child);
    await flush(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
  });

  it("uses a two-second automatic-trigger cooldown and removes listeners on destroy", async () => {
    vi.useFakeTimers();
    const instance = client({ appId: "app", onSubmit: async () => {}, screenshot: false, shortcut: { key: "h", ctrl: true, alt: true } });
    shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
    instance.close(); shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_001);
    shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
    instance.destroy(); instance.destroy();
    await vi.advanceTimersByTimeAsync(2_001); shortcut(); await flush();
    expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    await expect(instance.open()).rejects.toThrow(/destroy/i);
  });

  it("suppresses shortcuts when the document is unfocused or hidden", async () => {
    const instance = client({ appId: "app", onSubmit: async () => {}, screenshot: false, shortcut: { key: "h", ctrl: true, alt: true } });
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
    shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    shortcut(); await flush(); expect(document.querySelector("[data-feedback-sdk]")).toBeNull();
    instance.destroy();
  });

  it("keeps the two-second cooldown independent of wall-clock changes", async () => {
    vi.useFakeTimers();
    const instance = client({ appId: "app", screenshot: false, onSubmit: async () => {}, shortcut: { key: "h", ctrl: true, alt: true } });
    shortcut(); await flush(); instance.close();
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(2_001);
    shortcut(); await flush();
    expect(document.querySelector("[data-feedback-sdk]")).not.toBeNull();
  });
});
