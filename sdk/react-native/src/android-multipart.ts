import { utf8ByteSize } from './payload';

export interface AndroidMultipartFile { uri: string; name: string; type: string; byteSize: number }
export type AndroidMultipartPart = [string, string | AndroidMultipartFile];
export interface AndroidMultipartResponse { status: number; body: string; protocol?: string }

/** Android owns file streams until its promise settles, including after cancellation. */
export async function androidMultipart(url: string, headers: Record<string, string>, parts: AndroidMultipartPart[], signal: AbortSignal, timeoutMs = 30_000): Promise<AndroidMultipartResponse> {
  if (signal.aborted) throw new Error('Relay multipart upload cancelled.');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Relay multipart upload expired.');
  const timeout = Math.max(1, Math.min(30_000, Math.floor(timeoutMs)));
  const native = require('./NativeRelaySDK').default as {
    createId(): string;
    uploadMultipart(optionsJson: string): Promise<string>;
    cancelMultipart(requestId: string): void;
  } | null;
  if (!native || typeof native.uploadMultipart !== 'function' || typeof native.cancelMultipart !== 'function') throw new Error('Relay Android upload module is unavailable. Rebuild the native app.');
  const requestId = native.createId();
  const encoded = parts.map(([name, value]): AndroidMultipartPart => {
    if (typeof value === 'string') return [name, value];
    if (!Number.isSafeInteger(value.byteSize) || value.byteSize < 0) throw new Error('Invalid Relay file size.');
    return [name, { ...value, name: encodeURIComponent(value.name.replace(/\//g, '_')) }];
  });
  // Register cancellation only after native has created the request. A cancellation
  // during the bridge call is checked again below, before awaiting its settlement.
  const pending = native.uploadMultipart(JSON.stringify({ requestId, url, headers, timeoutMs: timeout, parts: encoded }));
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    try { native.cancelMultipart(requestId); } catch { /* Native settlement still owns stream cleanup. */ }
  };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const text = await pending;
    if (cancelled || signal.aborted) throw new Error('Relay multipart upload cancelled or expired.');
    const response: unknown = JSON.parse(text);
    if (!response || typeof response !== 'object' || Array.isArray(response)) throw new Error('Invalid Relay upload response.');
    const value = response as AndroidMultipartResponse;
    if (!Number.isInteger(value.status) || value.status < 100 || value.status > 599 || typeof value.body !== 'string' || utf8ByteSize(value.body) > 64 * 1024 || (value.protocol !== undefined && typeof value.protocol !== 'string')) throw new Error('Invalid Relay upload response.');
    return value;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
