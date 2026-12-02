import { captureReplayFrame } from "./capture";
import { createReplayRecorderWithCapture, type ReplayRecorder, type ReplayRecorderOptions } from "./replay-engine";

export type { ReplayRecorder, ReplayRecorderOptions, ReplayPreview } from "./replay-engine";

/** Opt-in, foreground-only DOM replay. Imports remain safe during server rendering. */
export function createReplayRecorder(options: ReplayRecorderOptions = {}): ReplayRecorder {
  return createReplayRecorderWithCapture(options, captureReplayFrame);
}
