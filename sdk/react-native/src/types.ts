export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
export type FeedbackContext = Record<string, JSONValue>;

export interface FeedbackPayload {
  type: string;
  value: JSONValue;
  truncated: boolean;
}
export type FeedbackInvocationResult = { status: 'presented' | 'alreadyOpen' } | { status: 'submitted'; reportId: string };

export interface FeedbackScreenshot {
  /** App-private temporary PNG. Read or copy before the submission handler resolves. */
  uri: string;
  mimeType: 'image/png';
  width: number;
  height: number;
  byteSize: number;
}

export interface FeedbackDelivery {
  baseUrl: string;
  projectId: string;
  triggerId: string;
  publishableKey: string;
  /** Per-request timeout for built-in delivery. Defaults to 30 seconds. */
  timeoutMs?: number;
}

export interface FeedbackReport {
  type: 'form' | 'event';
  id: string;
  invokedAt: string;
  trigger: 'code' | 'shake' | 'shortcut';
  message: string;
  app: { id: string; version?: string; build?: string };
  sdk: { name: string; version: '0.1.0'; platform: 'react-native' };
  device: Record<string, JSONValue>;
  context: FeedbackContext;
  data?: FeedbackPayload;
  screenshot?: FeedbackScreenshot;
}

export interface SubmitOptions { signal: AbortSignal }
export type SubmissionHandler = (report: FeedbackReport, options: SubmitOptions) => Promise<void>;

interface FeedbackSettings {
  appId?: string;
  appVersion?: string;
  appBuild?: string;
  context?: FeedbackContext;
  /** Host privacy restriction; true never overrides backend capture disabling. */
  screenshotEnabled?: boolean;
  /** Local-mode preference; connected clients use the backend shake setting. */
  shakeEnabled?: boolean;
}

export type FeedbackConfiguration = FeedbackSettings & (
  | { onSubmit: SubmissionHandler; delivery?: never; remoteConfiguration?: FeedbackDelivery }
  | { delivery: FeedbackDelivery; onSubmit?: never; remoteConfiguration?: never }
);

export interface FeedbackOpenOptions {
  context?: FeedbackContext;
  screenshotEnabled?: boolean;
}

export interface FeedbackInvocationOptions extends FeedbackOpenOptions {
  reportId?: string;
}

export type FeedbackOpenResult = 'presented' | 'alreadyOpen';

export interface FeedbackAPI {
  invoke(data?: unknown, options?: FeedbackInvocationOptions): Promise<FeedbackInvocationResult>;
  initialize(configuration: FeedbackConfiguration): Promise<void>;
  refreshConfiguration(): Promise<void>;
  open(options?: FeedbackOpenOptions): Promise<FeedbackOpenResult>;
  close(): Promise<void>;
  replaceContext(context: FeedbackContext): Promise<void>;
  clearContext(): Promise<void>;
  setScreenshotEnabled(enabled: boolean): Promise<void>;
  setShakeEnabled(enabled: boolean): Promise<void>;
  shutdown(): Promise<void>;
}
