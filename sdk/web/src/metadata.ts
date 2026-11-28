import type { FeedbackReport } from "./types";

export function snapshotDevice(): FeedbackReport["device"] {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    ...(navigator.userAgent ? { userAgent: navigator.userAgent } : {}),
    ...(navigator.language ? { language: navigator.language } : {}),
    ...(typeof navigator.onLine === "boolean" ? { online: navigator.onLine } : {}),
    viewport: {
      width,
      height,
      scale: window.devicePixelRatio || 1,
      orientation: width > height ? "landscape" : "portrait",
    },
  };
}
