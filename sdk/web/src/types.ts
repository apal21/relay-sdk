export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
export type RelayContext = Record<string, JSONValue>;
export type RelayErrorCode = "invalid-data" | "invalid-options" | "busy" | "cancelled" | "destroyed" | "delivery" | "screenshot-too-large";

export interface DiagnosticData {
  type: string;
  value: JSONValue;
  truncated: boolean;
}

export interface Screenshot {
  mimeType: "image/png";
  width: number;
  height: number;
  blob: Blob;
}

export interface RelayReceipt {
  id: string;
  submissionId: string;
  receivedAt: string;
}

export interface RelaySubmission {
  schemaVersion: 2;
  submissionId: string;
  invokedAt: string;
  kind: "data" | "diagnostic";
  data?: JSONValue | DiagnosticData;
  app: { id: string; version?: string; build?: string };
  sdk: { name: "@feedbackrelay/web"; version: "0.1.2"; platform: "web" };
  device: DeviceDiagnostics;
  context: RelayContext;
  screenshot?: Screenshot;
}

export interface DeviceDiagnostics {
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
  viewport?: { width: number; height: number; scale: number; orientation: "portrait" | "landscape" };
}

export interface RelayOptions {
  /** Defaults to the browser origin, or unknown when no non-opaque origin is available. */
  appId?: string;
  teamId: string;
  relayId: string;
  publishableKey: string;
  /** Defaults to https://api.feedbackrelay.app. */
  baseUrl?: string;
  appVersion?: string;
  appBuild?: string;
  context?: RelayContext;
  /** Local capture permission. Defaults to true. */
  screenshot?: boolean;
  /** Additional CSS selectors excluded from screenshots. */
  privateSelectors?: string[];
  uploadLimits?: UploadLimits;
  /** Optional recorder from @feedbackrelay/web/replay. Replaces PNG capture. */
  replay?: RelayReplayProvider;
}

export interface UploadLimits { maxFiles: number; maxFileBytes: number; maxTotalFileBytes: number }

/** The core uses these hooks without importing the optional video module. */
export interface RelayReplayProvider {
  attach(scope: { baseUrl: string; teamId: string; relayId: string; appId: string; publishableKey: string; privateSelectors: readonly string[]; enabled: boolean }): RelayReplayAttachment;
  clear(): void;
  destroy(): void;
}
export interface RelayReplayAttachment {
  freeze(submissionId: string, isRetry: boolean, allowed: boolean): RelayReplayLease;
  detach(): void;
}
export interface RelayReplayLease { accepted(receipt: RelayReceipt): void; cancel(): void }

export interface SendOptions {
  /** Reuse this ID only when retrying the same submission. */
  submissionId?: string;
  signal?: AbortSignal;
  /** Replaces the client context for this send. */
  context?: RelayContext;
  screenshot?: boolean;
  /** Local metadata and optional captured PNG before delivery. JSON excludes binary contents. */
  onCollected?: (json: string, screenshot?: Blob) => void | Promise<void>;
}

export interface RelayClient {
  send(data: unknown, options?: SendOptions): Promise<RelayReceipt>;
  setContext(context: RelayContext): void;
  clearContext(): void;
  /** Terminal and idempotent. Cancels pending work. */
  destroy(): void;
}
