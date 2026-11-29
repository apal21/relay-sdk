import { captureViewport } from "./capture";
import { copyContext } from "./context";
import { configurationLoader, createDelivery, ScreenshotTooLargeError } from "./delivery";
import { mountDialog, type DialogView } from "./dialog";
import { snapshotDevice } from "./metadata";
import { matchesShortcut, validateShortcut } from "./shortcut";
import { snapshotPayload } from "./payload";
import type { FeedbackClient, FeedbackContext, FeedbackInvocationOptions, FeedbackInvocationResult, FeedbackOptions, FeedbackPayload, FeedbackReport, KeyboardShortcut, OpenOptions, Screenshot, SubmissionHandler } from "./types";

export type { FeedbackClient, FeedbackContext, FeedbackDelivery, FeedbackInvocationOptions, FeedbackInvocationResult, FeedbackOptions, FeedbackPayload, FeedbackReport, JSONValue, KeyboardShortcut, OpenOptions, Screenshot, SubmissionHandler } from "./types";

export class FeedbackInvocationError extends Error {
  constructor(readonly reportId: string, message = "Could not submit the event. Retry using the same reportId.") { super(message); }
}

interface Draft {
  base?: Omit<FeedbackReport, "message" | "screenshot">;
  capture: AbortController;
  screenshotAllowed: boolean;
  submit?: AbortController;
  screenshot?: Screenshot;
  view?: DialogView;
  presentation: Promise<void>;
  presented: () => void;
  releaseSignal?: () => void;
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
  if (options.delivery && options.remoteConfiguration) throw new TypeError("delivery already supplies the configuration service.");
  const source = options.delivery ?? options.remoteConfiguration;
  const loadConfiguration = source ? configurationLoader(source) : undefined;
  let shortcut = !loadConfiguration && options.shortcut ? validateShortcut(options.shortcut) : undefined;
  let runtime: { type: "form" | "event"; enabled: boolean; screenshotEnabled: boolean } | undefined;
  let invocation: { controller: AbortController; capture: AbortController; screenshotAllowed: boolean } | undefined;
  let refreshing: { controller: AbortController; promise: Promise<void> } | undefined;
  let destroyed = false;
  let active: Draft | undefined;
  let listening = false;
  let lastShortcutAt = -Infinity;

  function ensureLive() { if (destroyed) throw new Error("Feedback client has been destroyed."); }
  function removeScreenshot() {
    if (invocation) { invocation.screenshotAllowed = false; invocation.capture.abort(); }
    if (!active) return;
    active.screenshotAllowed = false;
    active.capture.abort();
    delete active.screenshot;
    active.view?.removeScreenshot();
  }
  async function refreshConfiguration(): Promise<void> {
    ensureLive();
    if (!loadConfiguration) return Promise.resolve();
    if (refreshing) return refreshing.promise;
    const controller = new AbortController();
    const promise = loadConfiguration(controller.signal).then(value => {
      if (destroyed || controller.signal.aborted) throw new Error("Feedback configuration was cancelled.");
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid feedback configuration.");
      const settings = value as Record<string, unknown>;
      if (settings.schemaVersion !== 1 || !["form", "event"].includes(settings.type as string) || ![settings.enabled, settings.screenshotEnabled, settings.shakeEnabled].every(value => typeof value === "boolean")) {
        throw new TypeError("Unsupported or invalid feedback configuration.");
      }
      const nextShortcut = settings.shortcut == null ? undefined : validateShortcut(settings.shortcut as KeyboardShortcut);
      const previouslyLoaded = runtime !== undefined;
      const changedType = runtime !== undefined && runtime.type !== settings.type;
      runtime = { type: settings.type as "form" | "event", enabled: settings.enabled as boolean, screenshotEnabled: settings.screenshotEnabled as boolean };
      shortcut = runtime.enabled && runtime.type === "form" ? nextShortcut : undefined;
      updateListener();
      if (changedType || (!runtime.enabled && previouslyLoaded)) close();
      else if (!runtime.enabled || !runtime.screenshotEnabled) removeScreenshot();
      ensureLive();
    }).finally(() => { if (refreshing?.controller === controller) refreshing = undefined; });
    refreshing = { controller, promise };
    return promise;
  }
  function close(): void {
    // Detach owned work before cancellation callbacks can start another invocation.
    const operation = invocation;
    const draft = active;
    invocation = undefined;
    active = undefined;
    operation?.capture.abort(); operation?.controller.abort();
    if (!draft) return;
    draft.capture.abort();
    draft.submit?.abort();
    draft.view?.destroy();
    draft.releaseSignal?.();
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
      ...(base.data ? { data: JSON.parse(JSON.stringify(base.data)) as FeedbackPayload } : {}),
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
  async function open(options: OpenOptions = {}, trigger: "code" | "shortcut" = "code", data?: FeedbackPayload,
                      signal?: AbortSignal, prepared?: Omit<FeedbackReport, "message" | "screenshot">): Promise<void> {
    ensureLive();
    assertBrowser();
    if (invocation) throw new Error("A trigger invocation is already in progress.");
    if (active) return active.presentation;
    const capture = new AbortController();
    let presented!: () => void;
    let failedPresentation!: (error: unknown) => void;
    const presentation = new Promise<void>((resolve, reject) => { presented = resolve; failedPresentation = reject; });
    const draft: Draft = { capture, screenshotAllowed: screenshotsEnabled, presentation, presented };
    // Reserve the opening before host-controlled context/diagnostic getters can reenter.
    active = draft;
    void (async () => {
      try {
        if (signal) {
          const cancel = () => { if (active === draft) close(); };
          draft.releaseSignal = () => signal.removeEventListener("abort", cancel);
          if (signal.aborted) { cancel(); return; }
          signal.addEventListener("abort", cancel, { once: true });
        }
        const screenshot = options.screenshot;
        if (screenshot !== undefined && typeof screenshot !== "boolean") throw new TypeError("screenshot must be boolean.");
        const draftContext = copyContext(options.context ?? context);
        draft.base = prepared ? { ...prepared, type: "form" } : {
          type: "form", id: uuid(), invokedAt: new Date().toISOString(), trigger,
          app: { ...app },
          sdk: { name: "@feedback-sdk/web", version: "0.1.0", platform: "web" },
          device: snapshotDevice(), context: draftContext, ...(data ? { data } : {}),
        };
        if (loadConfiguration && !runtime) await refreshConfiguration();
        if (active !== draft) return;
        if (runtime && !runtime.enabled) throw new Error("Feedback is disabled by the service.");
        if (runtime?.type === "event") throw new Error("Use invoke(data) for an event trigger.");
        draft.screenshotAllowed = draft.screenshotAllowed && screenshotsEnabled && screenshot !== false && (!loadConfiguration || runtime?.screenshotEnabled === true);
        if (draft.screenshotAllowed) {
          const screenshot = await captureViewport({ signal: capture.signal, privateSelectors }).catch(() => undefined);
          if (screenshot && active === draft && draft.screenshotAllowed && !capture.signal.aborted) draft.screenshot = screenshot;
        }
        if (active !== draft) return;
        if (runtime && !runtime.enabled) throw new Error("Feedback is disabled by the service.");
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
          draft.releaseSignal?.();
          delete draft.screenshot;
          failedPresentation(error);
        }
      }
    })();
    return presentation;
  }
  async function invoke(input?: unknown, options: FeedbackInvocationOptions = {}): Promise<FeedbackInvocationResult> {
    ensureLive();
    if (typeof window === "undefined" || typeof document === "undefined") throw new Error("Triggers can only be invoked in a browser.");
    if (invocation) throw new Error("A trigger invocation is already in progress.");
    if (active) return { status: "alreadyOpen" };
    const operation = { controller: new AbortController(), capture: new AbortController(), screenshotAllowed: screenshotsEnabled };
    let id: string | undefined;
    let signal: AbortSignal | undefined;
    let eventStarted = false;
    invocation = operation;
    const cancel = () => { operation.controller.abort(signal?.reason); operation.capture.abort(); };
    const check = () => { if (destroyed || operation.controller.signal.aborted || invocation !== operation) throw new Error("Trigger invocation was cancelled."); };
    try {
      id = options.reportId ?? uuid();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new TypeError("reportId must be a UUID.");
      const screenshot = options.screenshot;
      if (screenshot !== undefined && typeof screenshot !== "boolean") throw new TypeError("screenshot must be boolean.");
      signal = options.signal;
      if (signal !== undefined && (!signal || typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) throw new TypeError("signal must be an AbortSignal.");
      if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
      check();
      const data = snapshotPayload(input);
      const report: FeedbackReport = {
        type: "event", id, invokedAt: new Date().toISOString(), trigger: "code", message: "",
        app: { ...app }, sdk: { name: "@feedback-sdk/web", version: "0.1.0", platform: "web" },
        device: snapshotDevice(), context: copyContext(options.context ?? context), data,
      };
      check();
      if (loadConfiguration && !runtime) await refreshConfiguration();
      check();
      if (runtime && !runtime.enabled) throw new Error("The trigger is disabled by the service.");
      if (!runtime || runtime.type === "form") {
        invocation = undefined;
        await open({ context: report.context, screenshot: operation.screenshotAllowed && screenshotsEnabled && screenshot !== false }, "code", data, signal, report);
        if (signal?.aborted || destroyed || (active as Draft | undefined)?.base?.id !== id) throw new Error("Trigger invocation was cancelled.");
        return { status: "presented" };
      }
      eventStarted = true;
      operation.screenshotAllowed = operation.screenshotAllowed && screenshotsEnabled && screenshot !== false && runtime.screenshotEnabled;
      if (operation.screenshotAllowed && document.body) {
        const image = await captureViewport({ signal: operation.capture.signal, privateSelectors }).catch(() => undefined);
        check();
        if (image && operation.screenshotAllowed) report.screenshot = image;
      }
      check();
      const result = onSubmit!(report, { signal: operation.controller.signal });
      if (!result || typeof result.then !== "function") throw new TypeError("onSubmit must return a Promise.");
      await result;
      check();
      return { status: "submitted", reportId: id };
    } catch (error) {
      if (operation.controller.signal.aborted || destroyed) throw new Error("Trigger invocation was cancelled.");
      if (eventStarted) throw new FeedbackInvocationError(id!, error instanceof ScreenshotTooLargeError ? "Event screenshot exceeds 8 MiB. Retry with screenshot: false and the same reportId." : undefined);
      throw error;
    } finally {
      if (invocation === operation) invocation = undefined;
      if (signal && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", cancel);
    }
  }
  function onKeyDown(event: KeyboardEvent) {
    const now = performance.now();
    if (destroyed || active || invocation || !shortcut || now - lastShortcutAt < 2_000 || !matchesShortcut(event, shortcut)) return;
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
  if (loadConfiguration && typeof window !== "undefined") {
    // Initialization failures stay observable through open()/refreshConfiguration().
    void refreshConfiguration().catch(() => undefined);
  } else if (!loadConfiguration) updateListener();
  return {
    invoke,
    refreshConfiguration,
    open: (options) => open(options),
    close,
    setContext(value) { ensureLive(); context = copyContext(value); },
    clearContext() { ensureLive(); context = {}; },
    setScreenshotEnabled(enabled) {
      ensureLive();
      if (typeof enabled !== "boolean") throw new TypeError("Screenshot enablement must be boolean.");
      screenshotsEnabled = enabled;
      if (!enabled) removeScreenshot();
    },
    setShortcut(value: KeyboardShortcut | null) {
      ensureLive();
      if (loadConfiguration) throw new Error("Configure the keyboard shortcut on the backend.");
      shortcut = value ? validateShortcut(value) : undefined;
      updateListener();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      refreshing?.controller.abort();
      close();
      onSubmit = undefined;
      shortcut = undefined;
      updateListener();
      context = {};
    },
  };
}
