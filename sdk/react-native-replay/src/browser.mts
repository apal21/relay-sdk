import { createReplayRecorder as createWebRecorder } from '@feedbackrelay/web/replay';
import type { ReplayOptions, ReplayRecorder } from './client.js';

export function createReplayRecorder(options: ReplayOptions = {}): ReplayRecorder {
  const recorder = createWebRecorder(options);
  return {
    get currentFPS() { return recorder.currentFPS; },
    attach(scope) { return recorder.attach({ ...scope, privateSelectors: scope.privateSelectors ?? [] }); },
    async preview() {
      const clip = await recorder.preview();
      const media = 'video' in clip ? {
        video: clip.video, byteSize: clip.video.size, width: clip.width, height: clip.height,
        durationMs: clip.durationMs, startedBeforeEventMs: clip.startedBeforeEventMs, endedBeforeEventMs: clip.endedBeforeEventMs,
      } : { omitted: clip.omitted, byteSize: 0, width: 0, height: 0, durationMs: 0 };
      return { ...media, release: () => clip.release() };
    },
    clear() { recorder.clear(); },
    destroy() { recorder.destroy(); },
  };
}
export type { ReplayOptions, ReplayPreview, ReplayRecorder } from './client.js';
