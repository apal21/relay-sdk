import { captureViewport } from "./capture";
import { copyContext } from "./context";
import { createDelivery, ScreenshotTooLargeError } from "./delivery";
import { mountDialog, type DialogView } from "./dialog";
import { snapshotDevice } from "./metadata";
import { matchesShortcut, validateShortcut } from "./shortcut";
import type { FeedbackClient, FeedbackContext, FeedbackOptions, FeedbackReport, KeyboardShortcut, OpenOptions, Screenshot, SubmissionHandler } from "./types";

export type { FeedbackClient, FeedbackContext, FeedbackDelivery, FeedbackOptions, FeedbackReport, JSONValue, KeyboardShortcut, OpenOptions, Screenshot, SubmissionHandler } from "./types";

interface Draft {
  base?: Omit<FeedbackReport, "message" | "screenshot">;
  capture: AbortController;
  screenshotAllowed: boolean;
  submit?: AbortController;
  screenshot?: Screenshot;
  view?: DialogView;
  presentation: Promise<void>;
  presented: () => void;
}

function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function assertBrowser(): void {
  if (typeof window === "undefined" || typeof document === "undefined" || !document.body) {
    throw new Error("Feedback can only open in a browser after document.body is available.");
  }
}

export function createFeedback(options: FeedbackOptions): FeedbackClient {
  if (!options || typeof options.appId !== "string" || options.appId.trim() === "") throw new TypeError("Feedback requires a nonempty appId.");
  if ((options.onSubmit !== undefined) === (options.delivery !== undefined)) throw new TypeError("Feedback requires exactly one of onSubmit or delivery.");
  if (options.onSubmit !== undefined && typeof options.onSubmit !== "function") throw new TypeError("Feedback requires an async onSubmit handler.");
  for (const key of ["appVersion", "appBuild"] as const) {
    if (options[key] !== undefined && typeof options[key] !== "string") throw new TypeError(`${key} must be a string.`);
  }
  if (options.screenshot !== undefined && typeof options.screenshot !== "boolean") throw new TypeError("screenshot must be boolean.");
  const app = {
    id: options.appId.trim(),
    ...(options.appVersion !== undefined ? { version: options.appVersion } : {}),
    ...(options.appBuild !== undefined ? { build: options.appBuild } : {}),
  };
  let onSubmit: SubmissionHandler | undefined = options.delivery !== undefined ? createDelivery(options.delivery) : options.onSubmit;
  const privateSelectors = [...(options.privateSelectors ?? [])];
  if (!privateSelectors.every((selector) => typeof selector === "string" && selector.trim())) throw new TypeError("privateSelectors must contain CSS selectors.");
  let context: FeedbackContext = copyContext(options.context ?? {});
  let screenshotsEnabled = options.screenshot !== false;
  let shortcut = options.shortcut ? validateShortcut(options.shortcut) : undefined;
  let destroyed = false;
  let active: Draft | undefined;
  let listening = false;
  let lastShortcutAt = -Infinity;

  function ensureLive() { if (destroyed) throw new Error("Feedback client has been destroyed."); }
  function close(): void {
    const draft = active;
    if (!draft) return;
    active = undefined;
    draft.capture.abort();
    draft.submit?.abort();
    draft.view?.destroy();
    delete draft.view;
    delete draft.screenshot;
    draft.presented();
  }
  async function submit(draft: Draft): Promise<void> {
    const base = draft.base;
    if (active !== draft || draft.submit || !draft.view || !base) return;
    const message = draft.view.message.value.trim();
    if (!message) return;
    const attempt = new AbortController();
    draft.submit = attempt;
    draft.view.setBusy(true);
    if (active !== draft) return;
    const report: FeedbackReport = {
      ...base,
      app: { ...base.app },
      sdk: { ...base.sdk },
      device: {
        ...base.device,
        viewport: { ...base.device.viewport },
        ...(base.device.visualViewport ? { visualViewport: { ...base.device.visualViewport } } : {}),
      },
      context: copyContext(base.context),
      message,
      ...(draft.screenshot ? { screenshot: { ...draft.screenshot } } : {}),
    };
    try {
      const result = onSubmit!(report, { signal: attempt.signal });
      if (!result || typeof result.then !== "function") throw new TypeError("onSubmit must return a Promise.");
      await result;
      if (active === draft && draft.submit === attempt && !attempt.signal.aborted) {
        delete draft.submit;
        close();
      }
    } catch (error) {
      if (active === draft && draft.submit === attempt && !attempt.signal.aborted) {
        delete draft.submit;
        draft.view?.setBusy(false);
        draft.view?.setError(error instanceof ScreenshotTooLargeError ? error.message : "Could not send feedback. Please try again.");
      }
    }
  }
  async function open(options: OpenOptions = {}, trigger: "code" | "shortcut" = "code"): Promise<void> {
    ensureLive();
    assertBrowser();
    if (active) return active.presentation;
    const capture = new AbortController();
    let presented!: () => void;
    let failedPresentation!: (error: unknown) => void;
    const presentation = new Promise<void>((resolve, reject) => { presented = resolve; failedPresentation = reject; });
    const draft: Draft = { capture, screenshotAllowed: false, presentation, presented };
    // Reserve the opening before host-controlled context/diagnostic getters can reenter.
    active = draft;
    void (async () => {
      try {
        const screenshot = options.screenshot;
        if (screenshot !== undefined && typeof screenshot !== "boolean") throw new TypeError("screenshot must be boolean.");
        const draftContext = copyContext(options.context ?? context);
        draft.screenshotAllowed = screenshotsEnabled && screenshot !== false;
        draft.base = {
          id: uuid(), invokedAt: new Date().toISOString(), trigger,
          app: { ...app },
          sdk: { name: "@feedback-sdk/web", version: "0.1.0", platform: "web" },
          device: snapshotDevice(), context: draftContext,
        };
        if (active !== draft) return;
        if (draft.screenshotAllowed) {
          const screenshot = await captureViewport({ signal: capture.signal, privateSelectors }).catch(() => undefined);
          if (screenshot && active === draft && draft.screenshotAllowed && !capture.signal.aborted) draft.screenshot = screenshot;
        }
        if (active !== draft) return;
        const view = mountDialog({
          ...(draft.screenshot ? { screenshot: draft.screenshot } : {}),
          captureFailed: draft.screenshotAllowed && !draft.screenshot,
          onRemoveScreenshot: () => { delete draft.screenshot; },
          onSubmit: () => { void submit(draft); },
          onClose: () => { if (active === draft) close(); },
        });
        // Showing/focusing a modal can synchronously run the host's event handlers.
        if (active !== draft) { view.destroy(); return; }
        draft.view = view;
        if (!draft.screenshotAllowed) view.removeScreenshot();
        draft.presented();
      } catch (error) {
        if (active === draft) {
          active = undefined;
          capture.abort();
          draft.view?.destroy();
          delete draft.screenshot;
          failedPresentation(error);
        }
      }
    })();
    return presentation;
  }
  function onKeyDown(event: KeyboardEvent) {
    const now = performance.now();
    if (destroyed || active || !shortcut || now - lastShortcutAt < 2_000 || !matchesShortcut(event, shortcut)) return;
    event.preventDefault();
    lastShortcutAt = now;
    // Keyboard events have no Promise consumer. Failures leave the host untouched.
    void open({}, "shortcut").catch(() => undefined);
  }
  function updateListener() {
    if (typeof document === "undefined") return;
    if (shortcut && !listening) { document.addEventListener("keydown", onKeyDown); listening = true; }
    if (!shortcut && listening) { document.removeEventListener("keydown", onKeyDown); listening = false; }
  }
  updateListener();
  return {
    open: (options) => open(options),
    close,
    setContext(value) { ensureLive(); context = copyContext(value); },
    clearContext() { ensureLive(); context = {}; },
    setScreenshotEnabled(enabled) {
      ensureLive();
      if (typeof enabled !== "boolean") throw new TypeError("Screenshot enablement must be boolean.");
      screenshotsEnabled = enabled;
      if (!enabled && active) {
        // Apply disabling to the active capture/preview too; enabling never resurrects discarded bytes.
        active.screenshotAllowed = false;
        active.capture.abort();
        delete active.screenshot;
        active.view?.removeScreenshot();
      }
    },
    setShortcut(value: KeyboardShortcut | null) {
      ensureLive();
      shortcut = value ? validateShortcut(value) : undefined;
      updateListener();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      close();
      onSubmit = undefined;
      shortcut = undefined;
      updateListener();
      context = {};
    },
  };
}
