import type { Screenshot } from "./types";

export interface CaptureOptions { signal: AbortSignal; privateSelectors?: readonly string[] }
let rendering = false;

/** DOM rendering only: never invokes screen sharing, a proxy, or an SDK-owned upload. */
export async function captureViewport({ signal, privateSelectors = [] }: CaptureOptions): Promise<Screenshot | undefined> {
  if (signal.aborted || rendering) return undefined;
  rendering = true;
  let width: number; let height: number; let scrollX: number; let scrollY: number; let scale: number; let selector: string;
  try {
    width = window.innerWidth;
    height = window.innerHeight;
    scrollX = window.scrollX;
    scrollY = window.scrollY;
    scale = Math.min(window.devicePixelRatio || 1, 2);
    selector = ["input[type='password']", "[data-relay-private]", ...privateSelectors].join(",");
  } catch { rendering = false; return undefined; }
  let finished = false;
  let timer: ReturnType<typeof setTimeout>;
  let frame: Element | undefined;
  let abort: () => void;
  const cancelled = new Promise<undefined>((resolve) => {
    abort = () => {
      finished = true;
      frame?.remove();
      resolve(undefined);
    };
    timer = setTimeout(abort, 5_000);
    signal.addEventListener("abort", abort, { once: true });
  });
  const work = (async (): Promise<Screenshot | undefined> => {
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
      ignoreElements: (element) => element.localName === "iframe" || excluded.has(element),
      onclone: (clonedDocument) => {
        frame = clonedDocument.defaultView?.frameElement ?? frame;
        if (finished || signal.aborted) {
          frame?.remove();
          throw new Error("Relay capture cancelled.");
        }
      },
    });
    // html2canvas inserts its one iframe synchronously before returning its Promise.
    // No await/event boundary occurs between the before/after lookup. Claim that
    // single newly-created frame, never remove pre-existing or later captures.
    frame ??= Array.from(document.querySelectorAll("iframe.html2canvas-container")).find((container) => !before.has(container));
    const canvas = await rendering;
    if (finished || signal.aborted) { canvas.width = canvas.height = 0; return undefined; }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    const result = blob && !finished && !signal.aborted
      ? { mimeType: "image/png" as const, width: canvas.width, height: canvas.height, blob }
      : undefined;
    canvas.width = canvas.height = 0;
    return result;
  })().catch(() => undefined).finally(() => { rendering = false; });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    finished = true;
    clearTimeout(timer!);
    signal.removeEventListener("abort", abort!);
    frame?.remove();
  }
}
