export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
export type RelayContext = Record<string, JSONValue>;
export interface RelayDiagnosticPayload { type: string; value: JSONValue; truncated: boolean }
export interface RelayConfiguration {
  appId: string;
  teamId: string;
  relayId: string;
  publishableKey: string;
  baseUrl?: string;
  appVersion?: string;
  appBuild?: string;
  context?: RelayContext;
  /** Host privacy restriction. Backend permission is also required. */
  screenshot?: boolean;
}
export interface RelaySendOptions {
  submissionId?: string;
  signal?: AbortSignal;
  /** Replaces the client's context for this submission only. */
  context?: RelayContext;
  /** False disables capture; true cannot override a host or backend prohibition. */
  screenshot?: boolean;
}
export interface RelayReceipt { id: string; submissionId: string; receivedAt: string }
export type RelayErrorCode = 'invalid-data' | 'invalid-options' | 'configuration' | 'disabled' | 'busy' | 'cancelled' | 'destroyed' | 'delivery' | 'screenshot-too-large';
export interface RelayClient {
  send(data: unknown, options?: RelaySendOptions): Promise<RelayReceipt>;
  setContext(context: RelayContext): void;
  clearContext(): void;
  destroy(): void;
}
