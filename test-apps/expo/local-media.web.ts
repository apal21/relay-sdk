import type { ReplayPreview } from '@feedbackrelay/react-native-replay';

export interface LocalScreenshot { uri: string; release(): void }
export function keepScreenshot(blob?: string | Blob): LocalScreenshot | undefined {
  if (!(blob instanceof Blob)) return;
  const uri = URL.createObjectURL(blob);
  let released = false;
  return { uri, release() { if (!released) { released = true; URL.revokeObjectURL(uri); } } };
}

export interface LocalReplayPreview { uri?: string; omitted?: string; byteSize: number; width: number; height: number; durationMs: number; stop?: () => Promise<void>; release(): Promise<void> }
export async function keepReplayPreview(borrowed: ReplayPreview): Promise<LocalReplayPreview> {
  let uri: string | undefined;
  try {
    if (borrowed.video) uri = URL.createObjectURL(borrowed.video);
    let released: Promise<void> | undefined;
    const result: LocalReplayPreview = {
      ...(uri ? { uri } : {}), ...(borrowed.omitted ? { omitted: borrowed.omitted } : {}),
      byteSize: borrowed.byteSize, width: borrowed.width, height: borrowed.height,
      durationMs: borrowed.durationMs,
      release() { return released ??= (async () => { try { await result.stop?.(); } catch {} if (uri) URL.revokeObjectURL(uri); })(); },
    };
    return result;
  } catch (error) { if (uri) URL.revokeObjectURL(uri); throw error; }
  finally { try { borrowed.release(); } catch {} }
}
