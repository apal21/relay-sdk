import type { RelayErrorCode } from "./types";

export class RelaySendError extends Error {
  readonly name = "RelaySendError";
  constructor(readonly code: RelayErrorCode, readonly submissionId: string, message: string) { super(message); }
}
