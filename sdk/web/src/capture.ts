import type { Screenshot } from "./types";

export interface CaptureOptions { signal: AbortSignal; privateSelectors?: readonly string[]; maxEdge?: number }
let rendering = false;

/** DOM rendering only: never invokes screen sharing, a proxy, or an SDK-owned upload. */
async function renderViewport<T>({ signal, privateSelectors = [], maxEdge }: CaptureOptions, consume: (canvas: HTMLCanvasElement) => Promise<T>): Promise<T | undefined> {
  if (signal.aborted || rendering) return undefined;
  rendering = true;
  let width: number; let height: number; let scrollX: number; let scrollY: number; let scale: number; let selector: string;
  try {
    width = window.innerWidth;
    height = window.innerHeight;
    scrollX = window.scrollX;
    scrollY = window.scrollY;
    scale = Math.min(window.devicePixelRatio || 1, 2);
    if (maxEdge !== undefined) scale = Math.min(1, maxEdge / Math.max(width, height));
    if (!(width > 0 && height > 0 && Number.isFinite(width + height + scale))) { rendering = false; return undefined; }
    selector = ["input[type='password']", "[data-relay-private]", ...privateSelectors].join(",");
  } catch { rendering = false; return undefined; }
  let finished = false;
  let timer: ReturnType<typeof setTimeout>;
  let frame: Element | undefined;
  const removeFrame = () => { try { frame?.remove(); } catch {} };
  let abort: () => void;
  const cancelled = new Promise<undefined>((resolve) => {
    abort = () => {
      finished = true;
      removeFrame();
      resolve(undefined);
    };
    timer = setTimeout(abort, 5_000);
    signal.addEventListener("abort", abort, { once: true });
  });
  const work = (async (): Promise<T | undefined> => {
    const { default: html2canvas } = await import("html2canvas");
    if (finished || signal.aborted) return undefined;
    const excluded = new Set<Element>();
    const collect = (root: Document | ShadowRoot) => {
      root.querySelectorAll(selector).forEach((element) => {
        excluded.add(element);
        // The renderer expands slots before consulting its child filter.
        if (element.localName === "slot" && root instanceof ShadowRoot) excluded.add(root.host);
      });
      root.querySelectorAll("*").forEach((element) => { if (element.shadowRoot) collect(element.shadowRoot); });
    };
    collect(document);
    // Root nodes are not passed through html2canvas's child filter. A missing body
    // would also leave its iframe loader waiting indefinitely.
    if (excluded.has(document.documentElement) || excluded.has(document.body)) return undefined;
    const before = new Set(document.querySelectorAll("iframe.html2canvas-container"));
    const rendering = html2canvas(document.documentElement, {
      x: scrollX, y: scrollY, width, height,
      windowWidth: width, windowHeight: height,
      scrollX, scrollY, scale,
      allowTaint: false,
      useCORS: true,
      logging: false,
      imageTimeout: 1_000,
      removeContainer: true,
      // Filter originals: custom-element cloning drops attributes and nested
      // iframe documents bypass clone callbacks. Omit frames rather than leak them.
      ignoreElements: (element) => {
        if (element.localName === "iframe" || excluded.has(element)) return true;
        // Empty CSSOM sheets have no snapshot; omit their stale source text too.
        if (element.tagName === "STYLE") {
          try { if ((element as HTMLStyleElement).sheet?.cssRules.length === 0) return true; } catch {}
        }
        return false;
      },
      onclone: async (clonedDocument) => {
        frame = clonedDocument.defaultView?.frameElement ?? frame;
        if (finished || signal.aborted) {
          removeFrame();
          throw new Error("Relay capture cancelled.");
        }
        // html2canvas 1.4.1 appends stale source text after its CSSOM snapshot.
        // Keep the snapshot so runtime styles retain their original cascade order.
        for (const style of clonedDocument.querySelectorAll("style")) {
          const snapshot = style.firstChild;
          if (style.tagName === "STYLE" && style.sheet && snapshot?.nodeType === Node.TEXT_NODE) {
            while (snapshot.nextSibling) style.removeChild(snapshot.nextSibling);
          }
        }
        await Promise.race([clonedDocument.fonts?.ready, cancelled]);
        if (finished || signal.aborted) throw new Error("Relay capture cancelled.");
      },
    });
    // html2canvas inserts its one iframe synchronously before returning its Promise.
    // No await/event boundary occurs between the before/after lookup. Claim that
    // single newly-created frame, never remove pre-existing or later captures.
    frame ??= Array.from(document.querySelectorAll("iframe.html2canvas-container")).find((container) => !before.has(container));
    const canvas = await rendering;
    try {
      if (finished || signal.aborted) return undefined;
      const result = await consume(canvas);
      return !finished && !signal.aborted ? result : undefined;
    } finally { canvas.width = canvas.height = 0; }
  })().catch(() => undefined).finally(() => { rendering = false; });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    finished = true;
    clearTimeout(timer!);
    signal.removeEventListener("abort", abort!);
    removeFrame();
  }
}

export function captureViewport(options: CaptureOptions): Promise<Screenshot | undefined> {
  return renderViewport(options, async canvas => {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    return blob ? { mimeType: "image/png" as const, width: canvas.width, height: canvas.height, blob } : undefined;
  });
}

/** The optional recorder consumes pixels directly, without a PNG encode/decode. */
export function captureReplayFrame(options: CaptureOptions, consume: (canvas: HTMLCanvasElement) => void): Promise<boolean | undefined> {
  return renderViewport(options, async canvas => { consume(canvas); return true; });
}
