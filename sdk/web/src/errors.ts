export interface RelayDeliveryDetails {
  status?: number;
  serverCode?: string;
  retryAfterMs?: number;
}

export class RelaySendError extends Error {
  readonly name = "RelaySendError";
  readonly status?: number;
  readonly serverCode?: string;
  readonly retryAfterMs?: number;

  constructor(readonly code: string, readonly submissionId: string, message: string, details?: RelayDeliveryDetails) {
    super(message);
    if (details?.status !== undefined) this.status = details.status;
    if (details?.serverCode !== undefined) this.serverCode = details.serverCode;
    if (details?.retryAfterMs !== undefined) this.retryAfterMs = details.retryAfterMs;
  }
}
