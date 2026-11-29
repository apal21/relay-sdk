// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFeedback } from "../src/index";
import { captureViewport } from "../src/capture";
import type { SubmissionHandler } from "../src/types";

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
afterEach(() => { clients.splice(0).forEach(value => value.destroy()); vi.useRealTimers(); });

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
      const report = JSON.parse(init.body as string);
      return { ok: true, json: async () => ({ receipt: { eventId: "accepted", reportId: report.id, receivedAt: "2026-11-28T00:00:00Z" } }) } as Response;
    });
    const previous = globalThis.fetch; globalThis.fetch = fetcher as typeof fetch;
    try {
      const instance = client({ appId: "app", delivery: { baseUrl: "https://api.example.test", projectId: "project", formId: "form", publishableKey: "pk_example" } });
      await instance.open(); message("Keep this draft"); submit(); await flush();
      expect(ui().textContent).toContain("Screenshot exceeds 8 MiB. Remove it and try again.");
      expect(ui().querySelector("textarea")?.disabled).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
      ui().querySelector<HTMLButtonElement>("figcaption button")!.click(); submit();
      await vi.waitFor(() => expect(document.querySelector("[data-feedback-sdk]")).toBeNull());
      const body = JSON.parse(fetcher.mock.calls[0]![1].body as string);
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
