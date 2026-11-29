export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
export type FeedbackContext = Record<string, JSONValue>;

export interface Screenshot {
  mimeType: "image/png";
  width: number;
  height: number;
  readonly byteSize: number;
  blob: Blob;
}

export interface FeedbackDelivery {
  baseUrl: string;
  projectId: string;
  formId: string;
  publishableKey: string;
  /** Per-request timeout for built-in delivery. Defaults to 30 seconds. */
  timeoutMs?: number;
}

export type SubmissionHandler = (report: FeedbackReport, options: { signal: AbortSignal }) => Promise<void>;

export interface FeedbackReport {
  id: string;
  invokedAt: string;
  trigger: "code" | "shortcut";
  message: string;
  app: { id: string; version?: string; build?: string };
  sdk: { name: "@feedback-sdk/web"; version: "0.1.0"; platform: "web" };
  device: {
    userAgent?: string;
    language?: string;
    online?: boolean;
    hardwareConcurrency?: number;
    deviceMemoryGiB?: number;
    maxTouchPoints?: number;
    screenWidth?: number;
    screenHeight?: number;
    screenAvailableWidth?: number;
    screenAvailableHeight?: number;
    colorDepth?: number;
    appearance?: "light" | "dark";
    reducedMotion?: boolean;
    contrast?: "more" | "less" | "custom" | "no-preference";
    forcedColors?: boolean;
    pointer?: "fine" | "coarse" | "none";
    hover?: boolean;
    layoutDirection?: "ltr" | "rtl";
    visualViewport?: { width: number; height: number; scale: number; offsetLeft?: number; offsetTop?: number };
    secureContext?: boolean;
    crossOriginIsolated?: boolean;
    networkEffectiveType?: "slow-2g" | "2g" | "3g" | "4g";
    networkRttMs?: number;
    networkDownlinkMbps?: number;
    networkSaveData?: boolean;
    viewport: { width: number; height: number; scale: number; orientation: "portrait" | "landscape" };
  };
  context: FeedbackContext;
  screenshot?: Screenshot;
}

export interface KeyboardShortcut {
  key: string;
  meta?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
}

interface FeedbackSettings {
  appId: string;
  appVersion?: string;
  appBuild?: string;
  context?: FeedbackContext;
  screenshot?: boolean;
  /** Additional CSS selectors omitted from capture; the live document is unchanged. */
  privateSelectors?: string[];
  /** Disabled until an explicit combination is supplied. Reserved shortcuts may be intercepted by the browser/OS. */
  shortcut?: KeyboardShortcut;
}

export type FeedbackOptions = FeedbackSettings & (
  | { onSubmit: SubmissionHandler; delivery?: never }
  | { delivery: FeedbackDelivery; onSubmit?: never }
);

export interface OpenOptions {
  /** Replaces the client's context for this draft. Does not merge. */
  context?: FeedbackContext;
  screenshot?: boolean;
}

export interface FeedbackClient {
  /** Resolves after presentation, rather than after submission. Concurrent calls reuse the active draft. */
  open(options?: OpenOptions): Promise<void>;
  close(): void;
  setContext(context: FeedbackContext): void;
  clearContext(): void;
  setScreenshotEnabled(enabled: boolean): void;
  setShortcut(shortcut: KeyboardShortcut | null): void;
  /** Terminal and idempotent. Cancel pending work and release listeners and image previews. */
  destroy(): void;
}
