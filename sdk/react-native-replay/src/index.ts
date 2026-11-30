import NativeRelayReplay from './NativeRelayReplay';
import { createRecorder, type ReplayOptions } from './client';
import type { RelayReplayProvider } from '@feedbackrelay/react-native';
export function createReplayRecorder(options: ReplayOptions = {}): RelayReplayProvider { return createRecorder(NativeRelayReplay, options); }
export type { ReplayOptions } from './client';
