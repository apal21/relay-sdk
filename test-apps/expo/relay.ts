export { createRelayClient, RelaySendError } from '@feedbackrelay/react-native';
export { createReplayRecorder } from '@feedbackrelay/react-native-replay';
export type { JSONValue, RelayClient, RelayReceipt, RelaySendOptions } from '@feedbackrelay/react-native';
import { File, Paths } from 'expo-file-system';
import type { ReplayPreview } from '@feedbackrelay/react-native-replay';

export interface LocalReplayPreview { uri?: string; omitted?: string; byteSize: number; width: number; height: number; durationMs: number; stop?: () => Promise<void>; release(): Promise<void> }
let previewIndex = 0;
export interface LocalScreenshot { uri: string; release(): void }
export function keepScreenshot(uri?: string): LocalScreenshot | undefined {
  if (!uri) return undefined;
  const file = new File(Paths.cache, `relay-screenshot-${Date.now()}-${++previewIndex}.png`);
  try { new File(uri).copySync(file); }
  catch (error) { try { file.delete(); } catch {} throw error; }
  let released = false;
  return { uri: file.uri, release() { if (released) return; released = true; try { file.delete(); } catch {} } };
}
export async function keepReplayPreview(borrowed: ReplayPreview): Promise<LocalReplayPreview> {
  let file: File | undefined;
  try {
    if (borrowed.uri) {
      file = new File(Paths.cache, `relay-preview-${Date.now()}-${++previewIndex}.mp4`);
      await new File(borrowed.uri).copy(file);
    }
    let released: Promise<void> | undefined;
    const result: LocalReplayPreview = {
      ...(file ? { uri: file.uri } : {}), ...(borrowed.omitted ? { omitted: borrowed.omitted } : {}),
      byteSize: borrowed.byteSize, width: borrowed.width, height: borrowed.height, durationMs: borrowed.durationMs,
      release() { return released ??= (async () => { try { await result.stop?.(); } catch {} try { await file?.delete(); } catch {} })(); },
    };
    return result;
  } catch (error) { try { await file?.delete(); } catch {} throw error; }
  finally { try { borrowed.release(); } catch {} }
}
