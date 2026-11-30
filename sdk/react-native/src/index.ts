import NativeRelaySDK from './NativeRelaySDK';
import { createClient } from './client';
import type { RelayClient, RelayConfiguration } from './types';

export function createRelayClient(configuration: RelayConfiguration): RelayClient {
  return createClient(NativeRelaySDK, configuration);
}
export { RelaySendError } from './errors';
export type * from './types';
