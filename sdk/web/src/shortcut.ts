import type { KeyboardShortcut } from "./types";

export function validateShortcut(shortcut: KeyboardShortcut): KeyboardShortcut {
  if (!shortcut || typeof shortcut.key !== "string" || shortcut.key.trim() === "") {
    throw new TypeError("A feedback shortcut requires an explicit key.");
  }
  if (![shortcut.meta, shortcut.ctrl, shortcut.alt].some(Boolean)) {
    throw new TypeError("A feedback shortcut must include Meta, Control or Alt.");
  }
  for (const key of ["meta", "ctrl", "alt", "shift"] as const) {
    if (shortcut[key] !== undefined && typeof shortcut[key] !== "boolean") throw new TypeError("Shortcut modifiers must be boolean.");
  }
  return { ...shortcut, key: shortcut.key.toLowerCase() };
}

export function matchesShortcut(event: KeyboardEvent, shortcut: KeyboardShortcut): boolean {
  if (event.repeat || event.isComposing || event.defaultPrevented || !document.hasFocus() || document.visibilityState !== "visible") return false;
  if (event.composedPath().some((target) => target instanceof Element && (
    target.matches("input,textarea,select,[role='textbox']") || (target instanceof HTMLElement && target.isContentEditable) || target.closest("[contenteditable]:not([contenteditable='false'])")
  ))) return false;
  return event.key.toLowerCase() === shortcut.key
    && event.metaKey === !!shortcut.meta
    && event.ctrlKey === !!shortcut.ctrl
    && event.altKey === !!shortcut.alt
    && event.shiftKey === !!shortcut.shift;
}
