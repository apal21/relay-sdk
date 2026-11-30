import type { RelayErrorCode } from './types';

export class RelaySendError extends Error {
  constructor(readonly code: RelayErrorCode, readonly submissionId: string, message: string) {
    super(message);
    this.name = 'RelaySendError';
  }
}
