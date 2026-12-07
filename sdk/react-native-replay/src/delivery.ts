import type { AndroidMultipartPart } from '@feedbackrelay/react-native/internal/android-multipart';

export interface ReplayVideo {
  uri?: string; omitted?: string; byteSize: number; width: number; height: number;
  durationMs: number; startedBeforeEventMs: number; endedBeforeEventMs: number;
}
export interface Destination { baseUrl: string; teamId: string; relayId: string; appId: string; publishableKey: string; enabled: boolean }
function httpURL(value: string): string {
  const url = new URL(value);
  if (!/^https?:\/\//i.test(value) || !/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || url.href.includes('#')) throw new Error('Invalid replay URL.');
  return url.href;
}
function check(signal: AbortSignal, deadline: number) { if (signal.aborted || Date.now() >= deadline) throw new Error('Replay cancelled or expired.'); }
export function validateVideo(video: ReplayVideo): void {
  if (typeof video.uri !== 'string' || !video.uri.startsWith('file://') || !Number.isSafeInteger(video.byteSize) || video.byteSize <= 0 || video.byteSize > 2 * 1024 * 1024 ||
      !Number.isSafeInteger(video.width) || video.width <= 0 || video.width > 720 || video.width % 2 !== 0 || !Number.isSafeInteger(video.height) || video.height <= 0 || video.height > 720 || video.height % 2 !== 0 ||
      ![video.durationMs, video.startedBeforeEventMs, video.endedBeforeEventMs].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000) || video.durationMs === 0 || video.endedBeforeEventMs > video.startedBeforeEventMs || Math.abs(video.durationMs - video.startedBeforeEventMs + video.endedBeforeEventMs) > 1) throw new Error('Invalid replay video.');
}
async function request(url: string, init: RequestInit, signal: AbortSignal, json = true, deadline = Infinity): Promise<Record<string, unknown>> {
  check(signal, deadline);
  const multipart = init.body instanceof FormData;
  const transport: typeof fetch = multipart ? require('react-native/Libraries/Network/fetch').fetch : fetch;
  const response = await transport(url, { ...init, signal, credentials: 'omit', redirect: 'error' });
  check(signal, deadline);
  if (!response.ok) throw new Error('Replay request failed.');
  if (!json) return {};
  const text = await response.text(); check(signal, deadline);
  let bytes = 0;
  for (const character of text) { const code = character.codePointAt(0)!; bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4; if (bytes > 64 * 1024) throw new Error('Replay response is too large.'); }
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid replay response.');
  return value as Record<string, unknown>;
}
export async function sendReplay(scope: Destination, submissionId: string, video: ReplayVideo, signal: AbortSignal, deadline = Infinity): Promise<void> {
  const endpoint = `${scope.baseUrl}/v1/sdk/teams/${encodeURIComponent(scope.teamId)}/relays/${encodeURIComponent(scope.relayId)}/replays`;
  const post = (url: string, body: unknown) => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay-Key': scope.publishableKey }, body: JSON.stringify(body) }, signal, true, deadline);
  let description: Record<string, unknown>;
  if (typeof video.omitted === 'string' && video.omitted) description = { omitted: /^[\x20-\x7e]{1,64}$/.test(video.omitted) ? video.omitted : 'capture-failed' };
  else {
    validateVideo(video);
    description = { video: { mimeType: 'video/mp4', byteSize: video.byteSize, width: video.width, height: video.height,
      durationMs: video.durationMs, startedBeforeEventMs: video.startedBeforeEventMs, endedBeforeEventMs: video.endedBeforeEventMs } };
  }
  const result = await post(endpoint, { protocolVersion: 1, submissionId, ...description });
  if (typeof result.id !== 'string' || !result.id || result.id === '.' || result.id === '..' || result.id.length > 512 || !['pending', 'ready', 'omitted', 'failed', 'expired'].includes(result.status as string)) throw new Error('Invalid replay receipt.');
  if (result.status !== 'pending') return;
  const upload = result.upload as { url?: unknown; fields?: unknown } | null;
  if (!video.uri || video.omitted || !upload || typeof upload.url !== 'string' || !upload.fields || typeof upload.fields !== 'object' || Array.isArray(upload.fields)) throw new Error('Invalid replay ticket.');
  const parts: AndroidMultipartPart[] = [];
  for (const [name, value] of Object.entries(upload.fields)) { if (typeof value !== 'string') throw new Error('Invalid replay field.'); parts.push([name, value]); }
  parts.push(['file', { uri: video.uri, type: 'video/mp4', name: `${submissionId}.mp4`, byteSize: video.byteSize }]);
  const uploadURL = httpURL(upload.url);
  check(signal, deadline);
  if (require('react-native').Platform.OS === 'android') {
    const { androidMultipart } = require('@feedbackrelay/react-native/internal/android-multipart') as typeof import('@feedbackrelay/react-native/internal/android-multipart');
    const response = await androidMultipart(uploadURL, {}, parts, signal, Math.min(30_000, Math.max(1, Math.ceil(deadline - Date.now()))));
    check(signal, deadline);
    if (response.status < 200 || response.status >= 300) throw new Error('Replay request failed.');
  } else {
    const body = new FormData();
    for (const [name, value] of parts) body.append(name, typeof value === 'string' ? value : { uri: value.uri, type: value.type, name: value.name } as unknown as Blob);
    await request(uploadURL, { method: 'POST', body }, signal, false, deadline);
  }
  const completed = await post(`${endpoint}/${encodeURIComponent(result.id)}/complete`, {});
  if (completed.id !== result.id || completed.status !== 'ready') throw new Error('Invalid replay completion.');
}
