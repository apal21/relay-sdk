import { createRecorder, type ReplayOptions, type ReplayRecorder } from './client';
export function createReplayRecorder(options: ReplayOptions = {}): ReplayRecorder {
  const native: typeof import('./NativeRelayReplay') = require('./NativeRelayReplay');
  return createRecorder(native.default, options);
}
export type { ReplayOptions, ReplayPreview, ReplayRecorder } from './client';
