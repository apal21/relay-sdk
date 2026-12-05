// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import html2canvas from "html2canvas";
import { captureViewport } from "../src/capture";

vi.mock("html2canvas", () => ({ default: vi.fn() }));
const render = vi.mocked(html2canvas);
const controllers: AbortController[] = [];
const signal = () => { const controller = new AbortController(); controllers.push(controller); return controller.signal; };

beforeEach(() => { render.mockReset(); document.body.innerHTML = ""; });
afterEach(() => { controllers.splice(0).forEach(controller => controller.abort()); vi.useRealTimers(); });

describe("bounded private DOM capture", () => {
  it("omits empty CSSOM sheets without omitting non-CSS or unreadable styles", async () => {
    render.mockImplementation(async (_element, options) => {
      const style = document.createElement("style"); style.textContent = ".label{color:red}"; document.body.append(style);
      expect(options!.ignoreElements!(style)).toBe(false);
      style.sheet!.deleteRule(0);
      expect(options!.ignoreElements!(style)).toBe(true);
      expect(style.textContent).toBe(".label{color:red}"); expect(style.sheet!.cssRules).toHaveLength(0);
      style.remove();
      const nonCSS = document.createElement("style"); nonCSS.type = "text/plain"; document.body.append(nonCSS);
      expect(options!.ignoreElements!(nonCSS)).toBe(false); nonCSS.remove();
      Object.defineProperty(style, "sheet", { get() { throw new DOMException("Restricted", "SecurityError"); } });
      expect(options!.ignoreElements!(style)).toBe(false);
      const canvas = document.createElement("canvas");
      canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" })); return canvas;
    });
    await expect(captureViewport({ signal: signal() })).resolves.toMatchObject({ mimeType: "image/png" });
  });

  it("keeps the CSSOM snapshot without stale source text and preserves non-CSS styles", async () => {
    render.mockImplementation(async (_element, options) => {
      const frame = document.createElement("iframe"); frame.className = "html2canvas-container"; document.body.append(frame);
      const cloned = frame.contentDocument!;
      const style = cloned.createElement("style");
      const snapshot = cloned.createTextNode(".label{color:white}");
      style.append(snapshot, ".label{color:black}", ".label{font-size:14px}"); cloned.head.append(style);
      const nonCSS = cloned.createElement("style"); nonCSS.type = "text/plain";
      nonCSS.append("first", "second"); cloned.head.append(nonCSS);
      const svg = cloned.createElementNS("http://www.w3.org/2000/svg", "style");
      svg.append(".one{}", ".two{}"); cloned.body.append(svg);
      await options!.onclone!(cloned, cloned.documentElement);
      expect(style.childNodes).toHaveLength(1); expect(style.firstChild).toBe(snapshot);
      expect(style.textContent).toBe(".label{color:white}");
      expect(nonCSS.textContent).toBe("firstsecond"); expect(nonCSS.childNodes).toHaveLength(2);
      expect(svg.textContent).toBe(".one{}.two{}"); expect(svg.childNodes).toHaveLength(2);
      const canvas = document.createElement("canvas");
      canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" })); return canvas;
    });
    await expect(captureViewport({ signal: signal() })).resolves.toMatchObject({ mimeType: "image/png" });
  });

  it("waits for clone fonts after restoring stylesheet order", async () => {
    let finishFonts!: () => void;
    const ready = new Promise<void>(resolve => { finishFonts = resolve; });
    let restored = false;
    render.mockImplementation(async (_element, options) => {
      const frame = document.createElement("iframe"); frame.className = "html2canvas-container"; document.body.append(frame);
      const cloned = frame.contentDocument!;
      Object.defineProperty(cloned, "fonts", { value: { ready } });
      await options!.onclone!(cloned, cloned.documentElement); restored = true;
      const canvas = document.createElement("canvas");
      canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" })); return canvas;
    });
    const pending = captureViewport({ signal: signal() });
    try {
      await vi.waitFor(() => expect(render).toHaveBeenCalled());
      expect(restored).toBe(false);
    } finally { finishFonts(); }
    await expect(pending).resolves.toMatchObject({ mimeType: "image/png" });
    expect(restored).toBe(true);
  });

  it.each(["abort", "timeout"] as const)("releases a cancelled clone font wait after %s", async action => {
    vi.useFakeTimers();
    let finishFonts!: () => void;
    const ready = new Promise<void>(resolve => { finishFonts = resolve; });
    const canvas = document.createElement("canvas");
    canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" }));
    render.mockImplementation(async (_element, options) => {
      const frame = document.createElement("iframe"); frame.className = "html2canvas-container"; document.body.append(frame);
      const cloned = frame.contentDocument!;
      Object.defineProperty(cloned, "fonts", { value: { ready } });
      await options!.onclone!(cloned, cloned.documentElement);
      return canvas;
    });
    const controller = new AbortController(); controllers.push(controller);
    const pending = captureViewport({ signal: controller.signal });
    try {
      await vi.waitFor(() => expect(render).toHaveBeenCalled());
      if (action === "abort") controller.abort();
      else await vi.advanceTimersByTimeAsync(5_100);
      await expect(pending).resolves.toBeUndefined();
      await vi.dynamicImportSettled();
      expect(document.querySelector("iframe.html2canvas-container")).toBeNull();
      render.mockResolvedValue(canvas);
      await expect(captureViewport({ signal: signal() })).resolves.toMatchObject({ mimeType: "image/png" });
    } finally { finishFonts(); await vi.dynamicImportSettled(); }
  });

  it("allows a later capture after an early viewport getter fails", async () => {
    const previous = Object.getOwnPropertyDescriptor(window, "innerWidth")!;
    Object.defineProperty(window, "innerWidth", { configurable: true, get() { throw new Error("Viewport unavailable"); } });
    try {
      await expect(captureViewport({ signal: signal() })).resolves.toBeUndefined();
      expect(render).not.toHaveBeenCalled();
    } finally { Object.defineProperty(window, "innerWidth", previous); }
    render.mockImplementation(async () => {
      const canvas = document.createElement("canvas"); canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" })); return canvas;
    });
    await expect(captureViewport({ signal: signal() })).resolves.toMatchObject({ mimeType: "image/png" });
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("gives up after five seconds when the renderer never settles and removes its clone", async () => {
    vi.useFakeTimers();
    let finish: ((canvas: HTMLCanvasElement) => void) | undefined;
    render.mockImplementation(() => {
      const frame = document.createElement("iframe"); frame.className = "html2canvas-container"; document.body.append(frame);
      return new Promise(resolve => { finish = resolve; });
    });
    const controller = new AbortController(); controllers.push(controller);
    const capture = captureViewport({ signal: controller.signal });
    try {
      await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(5_100);
      await expect(capture).resolves.toBeUndefined();
      expect(document.querySelector("iframe.html2canvas-container")).toBeNull();
      await expect(captureViewport({ signal: signal() })).resolves.toBeUndefined();
      expect(render).toHaveBeenCalledTimes(1);
    } finally {
      controller.abort(); finish?.(document.createElement("canvas"));
      await capture.catch(() => {}); await vi.dynamicImportSettled();
    }
  });

  it.each(["abort", "timeout"] as const)("contains failing frame removal during %s without releasing an active renderer", async action => {
    vi.useFakeTimers(); let finish: ((canvas: HTMLCanvasElement) => void) | undefined; let frame: HTMLIFrameElement | undefined;
    render.mockImplementation(() => {
      frame = document.createElement("iframe"); frame.className = "html2canvas-container";
      frame.remove = () => { throw new Error("Host removal failed"); }; document.body.append(frame);
      return new Promise(resolve => { finish = resolve; });
    });
    const controller = new AbortController(); controllers.push(controller);
    const pending = captureViewport({ signal: controller.signal });
    try {
      await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
      if (action === "abort") expect(() => controller.abort()).not.toThrow();
      else await vi.advanceTimersByTimeAsync(5_100);
      await expect(pending).resolves.toBeUndefined();
      await expect(captureViewport({ signal: signal() })).resolves.toBeUndefined(); expect(render).toHaveBeenCalledTimes(1);
    } finally {
      controller.abort(); finish?.(document.createElement("canvas"));
      await pending.catch(() => {}); await vi.dynamicImportSettled();
      if (frame?.parentNode) frame.parentNode.removeChild(frame);
    }
  });

  it("filters original private nodes, including custom hosts and scoped selectors, without changing the live page", async () => {
    document.body.innerHTML = '<input type="password" value="secret"><secret-panel data-relay-private><span>Account 123</span></secret-panel><div class="custom-secret">Another secret</div><div id="public">Public</div>';
    render.mockImplementation(async (_element, options) => {
      for (const selector of ["input", "secret-panel", ".custom-secret"]) {
        expect(options!.ignoreElements!(document.querySelector(selector)!)).toBe(true);
      }
      expect(options!.ignoreElements!(document.querySelector("#public")!)).toBe(false);
      expect(options!.ignoreElements!(document.createElement("iframe"))).toBe(true);
      const frame = document.createElement("iframe"); frame.className = "html2canvas-container"; document.body.append(frame);
      const cloned = frame.contentDocument!;
      await options!.onclone!(cloned, cloned.documentElement);
      const canvas = document.createElement("canvas"); canvas.width = innerWidth; canvas.height = innerHeight;
      canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" }));
      return canvas;
    });
    const result = await captureViewport({ signal: signal(), privateSelectors: [":scope .custom-secret"] });
    expect(result?.mimeType).toBe("image/png"); expect(result?.blob).toBeInstanceOf(Blob);
    expect(document.querySelector<HTMLInputElement>("input")!.value).toBe("secret");
    expect(document.querySelector<HTMLElement>("[data-relay-private]")!.style.opacity).toBe("");
    expect(document.querySelector("iframe.html2canvas-container")).toBeNull();
    expect(render.mock.calls[0]![1]).toMatchObject({ width: innerWidth, height: innerHeight, allowTaint: false, useCORS: true, logging: false });
  });

  it("fails closed when a privacy selector is invalid", async () => {
    await expect(captureViewport({ signal: signal(), privateSelectors: ["["] })).resolves.toBeUndefined();
    expect(render).not.toHaveBeenCalled();
  });

  it.each(["html", "body"])("omits capture when the whole %s is private", async (selector) => {
    const element = document.querySelector(selector)!;
    element.setAttribute("data-relay-private", "");
    try {
      await expect(captureViewport({ signal: signal() })).resolves.toBeUndefined();
      expect(render).not.toHaveBeenCalled();
    } finally { element.removeAttribute("data-relay-private"); }
  });

  it("filters private content added while the lazy renderer loads", async () => {
    const pending = captureViewport({ signal: signal() });
    const privateNode = document.createElement("div"); privateNode.setAttribute("data-relay-private", "");
    document.body.append(privateNode);
    render.mockImplementation(async (_element, options) => {
      expect(options!.ignoreElements!(privateNode)).toBe(true);
      const canvas = document.createElement("canvas");
      canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" }));
      return canvas;
    });
    await pending;
  });

  it("omits a shadow component when its slot is private", async () => {
    const host = document.createElement("div");
    host.attachShadow({ mode: "open" }).innerHTML = '<slot data-relay-private></slot>';
    host.append("Private assigned text"); document.body.append(host);
    render.mockImplementation(async (_element, options) => {
      expect(options!.ignoreElements!(host)).toBe(true);
      const canvas = document.createElement("canvas");
      canvas.toBlob = callback => callback(new Blob(["png"], { type: "image/png" }));
      return canvas;
    });
    await captureViewport({ signal: signal() });
    expect(host.textContent).toBe("Private assigned text");
  });

  it("does not start a renderer after cancellation", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(captureViewport({ signal: controller.signal })).resolves.toBeUndefined();
    expect(render).not.toHaveBeenCalled();
  });

  it("keeps a pre-existing external capture iframe when its own capture is canceled", async () => {
    const existing = document.createElement("iframe"); existing.className = "html2canvas-container"; document.body.append(existing);
    let owned: HTMLIFrameElement | undefined;
    let finish: ((canvas: HTMLCanvasElement) => void) | undefined;
    render.mockImplementation(() => {
      owned = document.createElement("iframe"); owned.className = "html2canvas-container"; document.body.append(owned);
      return new Promise(resolve => { finish = resolve; });
    });
    const controller = new AbortController(); controllers.push(controller);
    const pending = captureViewport({ signal: controller.signal });
    try {
      await vi.waitFor(() => expect(render).toHaveBeenCalled());
      controller.abort();
      await expect(pending).resolves.toBeUndefined();
      expect(existing.isConnected).toBe(true);
      expect(owned?.isConnected).toBe(false);
      await expect(captureViewport({ signal: signal() })).resolves.toBeUndefined();
      expect(render).toHaveBeenCalledTimes(1);
    } finally {
      controller.abort(); finish?.(document.createElement("canvas"));
      await pending.catch(() => {}); await vi.dynamicImportSettled();
    }
  });
});
