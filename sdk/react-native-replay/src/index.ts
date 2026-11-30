import NativeRelayReplay from './NativeRelayReplay';
import { createRecorder, type ReplayOptions, type ReplayRecorder } from './client';
export function createReplayRecorder(options: ReplayOptions = {}): ReplayRecorder { return createRecorder(NativeRelayReplay, options); }
export type { ReplayOptions, ReplayPreview, ReplayRecorder } from './client';
