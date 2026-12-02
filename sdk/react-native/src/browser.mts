import { createRelayClient as createWebClient } from '@feedbackrelay/web';
import type { RelayClient, RelayConfiguration } from './types.js';

export function createRelayClient(configuration: RelayConfiguration): RelayClient {
  return createWebClient(configuration);
}
export { RelaySendError } from '@feedbackrelay/web';
export type * from './types.js';
