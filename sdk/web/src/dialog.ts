import type { Screenshot } from "./types";

export interface DialogView {
  message: HTMLTextAreaElement;
  setBusy(busy: boolean): void;
  setError(message: string): void;
  removeScreenshot(): void;
  destroy(): void;
}

interface DialogOptions {
  screenshot?: Screenshot;
  captureFailed: boolean;
  onRemoveScreenshot: () => void;
  onSubmit: () => void;
  onClose: () => void;
}

const styles = `
:host { all: initial; color-scheme: light dark; font-family: system-ui, sans-serif; }
*, *::before, *::after { box-sizing: border-box; }
dialog { color: CanvasText; background: Canvas; border: 1px solid GrayText; border-radius: 14px; padding: 24px; width: min(460px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; box-shadow: 0 12px 64px #0004; font: 15px/1.5 system-ui, sans-serif; }
dialog::backdrop { background: #0006; }
form { display: grid; gap: 16px; margin: 0; }
header, footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
h2 { font-size: 20px; line-height: 1.2; margin: 0; }
label { display: block; font-weight: 600; margin-bottom: 6px; }
textarea { resize: vertical; width: 100%; min-height: 130px; padding: 10px; border: 1px solid GrayText; border-radius: 6px; background: Field; color: FieldText; font: inherit; }
button { font: inherit; padding: 8px 14px; border: 1px solid GrayText; border-radius: 6px; color: ButtonText; background: ButtonFace; cursor: pointer; }
button[type=submit] { background: Highlight; color: HighlightText; border-color: Highlight; }
button:disabled { opacity: .55; cursor: default; }
:focus-visible { outline: 3px solid Highlight; outline-offset: 3px; }
figure { margin: 0; display: grid; gap: 8px; }
img { display: block; max-width: 100%; max-height: 220px; margin: auto; border: 1px solid GrayText; border-radius: 4px; object-fit: contain; }
figcaption { display: flex; align-items: center; justify-content: space-between; font-size: 13px; gap: 8px; }
[role=status] { min-height: 1.5em; font-size: 13px; margin: 0; }
.error { color: light-dark(#a51c20, #ffb4ab); }
`;

export function mountDialog(options: DialogOptions): DialogView {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  const previousFocus = focused instanceof HTMLElement ? focused : undefined;
  const host = document.createElement("div");
  host.setAttribute("data-feedback-sdk", "");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${styles}</style><dialog aria-label="Feedback"><form novalidate><header><h2>Send feedback</h2><button type="button" aria-label="Close">Close</button></header><div><label for="feedback-message">Feedback</label><textarea id="feedback-message" name="feedback" required placeholder="Tell us what happened…" autofocus></textarea></div><p role="status" aria-live="polite"></p><footer><span></span><button type="submit" disabled>Submit</button></footer></form></dialog>`;
  const dialog = shadow.querySelector("dialog")!;
  const form = shadow.querySelector("form")!;
  const message = shadow.querySelector("textarea")!;
  const submit = shadow.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const close = shadow.querySelector<HTMLButtonElement>("button[aria-label=Close]")!;
  const status = shadow.querySelector<HTMLParagraphElement>("[role=status]")!;
  let previewURL: string | undefined;
  let remove: HTMLButtonElement | undefined;
  let busy = false;
  let destroyed = false;
  let figure: HTMLElement | undefined;
  const removeScreenshot = () => {
    options.onRemoveScreenshot();
    figure?.remove();
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = undefined;
  };

  if (options.screenshot) {
    figure = document.createElement("figure");
    const image = document.createElement("img");
    image.alt = "Screenshot of the app before opening feedback";
    previewURL = URL.createObjectURL(options.screenshot.blob);
    // The draft owns the Blob; the view only needs its revocable URL.
    delete options.screenshot;
    image.src = previewURL;
    const caption = document.createElement("figcaption");
    const label = document.createElement("span");
    label.textContent = "Screenshot included";
    remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove screenshot";
    remove.addEventListener("click", () => {
      if (busy || destroyed) return;
      removeScreenshot();
      message.focus();
    });
    caption.append(label, remove);
    figure.append(image, caption);
    status.before(figure);
  } else if (options.captureFailed) {
    status.textContent = "Screenshot unavailable. You can still send feedback.";
  }
  message.addEventListener("input", () => {
    submit.disabled = busy || message.value.trim().length === 0;
    if (status.classList.contains("error")) { status.classList.remove("error"); status.textContent = ""; }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!busy && message.value.trim()) options.onSubmit();
  });
  close.addEventListener("click", options.onClose);
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); options.onClose(); });
  document.body.append(host);
  try {
    if (typeof dialog.showModal !== "function") throw new Error("Feedback requires a browser with modal dialog support.");
    dialog.showModal();
    message.focus();
  } catch (error) {
    host.remove();
    if (previewURL) URL.revokeObjectURL(previewURL);
    throw error;
  }
  return {
    message,
    setBusy(value) {
      busy = value;
      submit.disabled = value || message.value.trim().length === 0;
      message.disabled = value;
      if (remove) remove.disabled = value;
      form.setAttribute("aria-busy", String(value));
      status.classList.remove("error");
      status.textContent = value ? "Sending feedback…" : "";
    },
    setError(text) { status.classList.add("error"); status.textContent = text; },
    removeScreenshot,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (dialog.open) dialog.close();
      host.remove();
      if (previewURL) URL.revokeObjectURL(previewURL);
      if (previousFocus?.isConnected) previousFocus.focus();
    },
  };
}
