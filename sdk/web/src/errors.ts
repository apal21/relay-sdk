export class RelaySendError extends Error {
  readonly name = "RelaySendError";
  constructor(readonly code: string, readonly submissionId: string, message: string) { super(message); }
}
