export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
export type RelayContext = Record<string, JSONValue>;
export interface RelayDiagnosticPayload { type: string; value: JSONValue; truncated: boolean }
export interface RelayConfiguration {
  appId?: string;
  teamId: string;
  relayId: string;
  publishableKey: string;
  baseUrl?: string;
  appVersion?: string;
  appBuild?: string;
  context?: RelayContext;
  /** Local media capture ceiling. Defaults to true. */
  screenshot?: boolean;
  /** Browser-only CSS selectors excluded from capture. */
  privateSelectors?: string[];
  uploadLimits?: UploadLimits;
  replay?: RelayReplayProvider;
}
export interface UploadLimits { maxFiles: number; maxFileBytes: number; maxTotalFileBytes: number }
export interface RelayReplayProvider {
  attach(scope: { baseUrl: string; teamId: string; relayId: string; appId: string; publishableKey: string; enabled: boolean; privateSelectors?: readonly string[] }): RelayReplayAttachment;
  clear(): void;
  destroy(): void;
}
export interface RelayReplayAttachment { freeze(submissionId: string, isRetry: boolean, allowed: boolean): RelayReplayLease; detach(): void }
export interface RelayReplayLease { accepted(receipt: RelayReceipt): void; cancel(): void }
export interface RelaySendOptions {
  submissionId?: string;
  signal?: AbortSignal;
  /** Replaces the client's context for this submission only. */
  context?: RelayContext;
  /** False disables capture; true cannot override the client's prohibition. */
  screenshot?: boolean;
  /** Native PNG URIs are borrowed until callback return; browser PNG Blobs may be retained. */
  onCollected?: (json: string, screenshot?: string | Blob) => void | Promise<void>;
}
export interface RelayReceipt { id: string; submissionId: string; receivedAt: string }
export type RelayErrorCode = 'invalid-data' | 'invalid-options' | 'busy' | 'cancelled' | 'destroyed' | 'delivery' | 'screenshot-too-large';
export interface RelayClient {
  send(data: unknown, options?: RelaySendOptions): Promise<RelayReceipt>;
  setContext(context: RelayContext): void;
  clearContext(): void;
  destroy(): void;
}
