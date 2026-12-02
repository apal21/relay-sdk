import { createClient } from './client';
import type { RelayClient, RelayConfiguration } from './types';

export function createRelayClient(configuration: RelayConfiguration): RelayClient {
  const native: typeof import('./NativeRelaySDK').default = require('./NativeRelaySDK').default;
  return createClient(native, configuration);
}
export { RelaySendError } from './errors';
export type * from './types';
