export { createRelayClient, RelaySendError } from '@feedbackrelay/web';
export { createReplayRecorder } from '@feedbackrelay/web/replay';
export type { JSONValue, RelayClient, RelayReceipt, SendOptions as RelaySendOptions } from '@feedbackrelay/web';
import type { createReplayRecorder } from '@feedbackrelay/web/replay';

export interface LocalScreenshot { uri: string; release(): void }
export function keepScreenshot(blob?: Blob): LocalScreenshot | undefined {
  if (!blob) return;
  const uri = URL.createObjectURL(blob);
  let released = false;
  return { uri, release() { if (!released) { released = true; URL.revokeObjectURL(uri); } } };
}

export interface LocalReplayPreview { uri?: string; omitted?: string; byteSize: number; width: number; height: number; durationMs: number; stop?: () => Promise<void>; release(): Promise<void> }
export async function keepReplayPreview(borrowed: Awaited<ReturnType<ReturnType<typeof createReplayRecorder>['preview']>>): Promise<LocalReplayPreview> {
  let uri: string | undefined;
  try {
    if ('video' in borrowed) uri = URL.createObjectURL(borrowed.video);
    let released: Promise<void> | undefined;
    const result: LocalReplayPreview = {
      ...(uri ? { uri } : {}), ...('omitted' in borrowed ? { omitted: borrowed.omitted } : {}),
      byteSize: 'video' in borrowed ? borrowed.video.size : 0, width: 'width' in borrowed ? borrowed.width : 0, height: 'height' in borrowed ? borrowed.height : 0,
      durationMs: 'durationMs' in borrowed ? borrowed.durationMs : 0,
      release() { return released ??= (async () => { try { await result.stop?.(); } catch {} if (uri) URL.revokeObjectURL(uri); })(); },
    };
    return result;
  } catch (error) { if (uri) URL.revokeObjectURL(uri); throw error; }
  finally { try { borrowed.release(); } catch {} }
}
