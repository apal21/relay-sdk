import { utf8ByteSize } from './payload';
import type { JSONValue, RelayReceipt } from './types';
import type { FormPart } from './data';

export interface Screenshot {
  uri: string; mimeType: 'image/png'; width: number; height: number; byteSize: number;
}
export interface Snapshot {
  app: { id: string; version?: string; build?: string };
  device: Record<string, JSONValue>;
  screenshot?: Screenshot;
}
export interface Envelope {
  schemaVersion: 2; submissionId: string; invokedAt: string; kind: 'data' | 'diagnostic';
  data?: JSONValue; app: Snapshot['app']; sdk: { name: string; version: string; platform: 'react-native' };
  device: Snapshot['device']; context: Record<string, JSONValue>;
}
export class TransportError extends Error {
  constructor(readonly code: 'configuration' | 'delivery' | 'screenshot-too-large', message: string) { super(message); }
}
export interface UploadLimits { maxFiles: number; maxFileBytes: number; maxTotalFileBytes: number }

export function httpURL(value: string, base = false): string {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || url.hash || (base && url.search)) {
    throw new TypeError('Relay requires an HTTP(S) URL without credentials, fragments or a base query.');
  }
  return base ? url.href.replace(/\/+$/, '') : url.href;
}

function aborted(signal: AbortSignal) { if (signal.aborted) throw new Error('Relay submission cancelled.'); }
async function request(url: string, init: RequestInit, signal: AbortSignal, json = true): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 30_000);
  try {
    aborted(controller.signal);
    // Expo's replacement fetch rejects native file-URI parts. RN's installed
    // transport uploads them without reading PNG bytes into JavaScript.
    const transport: typeof fetch = init.body instanceof FormData
      ? require('react-native/Libraries/Network/fetch').fetch : fetch;
    const response = await transport(url, { ...init, signal: controller.signal, credentials: 'omit', redirect: 'error' });
    aborted(controller.signal);
    if (!response.ok) throw new Error('Relay request failed.');
    if (!json) return {};
    const text = await response.text();
    aborted(controller.signal);
    if (utf8ByteSize(text) > 64 * 1024) throw new Error('Relay response is too large.');
    const result: unknown = JSON.parse(text);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid Relay response.');
    return result as Record<string, unknown>;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

export async function loadSettings(endpoint: string, key: string, signal: AbortSignal): Promise<{ enabled: boolean; screenshotEnabled: boolean; uploadLimits: UploadLimits }> {
  try {
    const value = await request(endpoint, { method: 'GET', headers: { 'X-Relay-Key': key, 'Cache-Control': 'no-cache' } }, signal);
    if (value.schemaVersion !== 2 || typeof value.enabled !== 'boolean' || typeof value.screenshotEnabled !== 'boolean') throw new Error();
    let uploadLimits: UploadLimits = { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 };
    if (Object.hasOwn(value, 'uploadLimits')) {
      const limits = value.uploadLimits as Record<string, unknown> | null;
      if (!limits || typeof limits !== 'object' || Array.isArray(limits) || ['maxFiles', 'maxFileBytes', 'maxTotalFileBytes'].some(name => !Number.isSafeInteger(limits[name]) || (limits[name] as number) < 0)) throw new Error();
      uploadLimits = { maxFiles: limits.maxFiles as number, maxFileBytes: limits.maxFileBytes as number, maxTotalFileBytes: limits.maxTotalFileBytes as number };
    }
    return { enabled: value.enabled, screenshotEnabled: value.screenshotEnabled, uploadLimits };
  } catch { throw new TransportError('configuration', 'Could not load Relay configuration. Try again.'); }
}

export async function deliver(endpoint: string, key: string, envelope: Envelope, image: Screenshot | undefined, signal: AbortSignal, parts?: FormPart[]): Promise<RelayReceipt> {
  const json = async (route: string, body: unknown) => {
    const text = JSON.stringify(body);
    if (utf8ByteSize(text) > 128 * 1024) throw new TransportError('delivery', 'Relay submission exceeds 128 KiB.');
    return request(route ? `${endpoint}/${route}` : endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay-Key': key }, body: text,
    }, signal);
  };
  const receipt = (body: Record<string, unknown>): RelayReceipt | undefined => {
    if (!Object.hasOwn(body, 'receipt')) return undefined;
    const value = body.receipt as Record<string, unknown> | null;
    if (!value || typeof value.id !== 'string' || !value.id || value.submissionId !== envelope.submissionId || typeof value.receivedAt !== 'string' || !Number.isFinite(Date.parse(value.receivedAt))) {
      throw new Error('Invalid Relay receipt.');
    }
    return { id: value.id, submissionId: value.submissionId as string, receivedAt: value.receivedAt };
  };
  try {
    let uploadId: string | undefined;
    let screenshot: Omit<Screenshot, 'uri'> | undefined;
    if (image) {
      if (!Number.isSafeInteger(image.byteSize) || image.byteSize <= 0 || image.mimeType !== 'image/png' || !Number.isSafeInteger(image.width) || image.width <= 0 || !Number.isSafeInteger(image.height) || image.height <= 0 || !image.uri.startsWith('file://')) throw new Error('Invalid native screenshot.');
      if (image.byteSize > 8 * 1024 * 1024) throw new TransportError('screenshot-too-large', 'Screenshot exceeds 8 MiB. Retry with screenshot: false and the same submissionId.');
      screenshot = { mimeType: image.mimeType, width: image.width, height: image.height, byteSize: image.byteSize };
      const ticket = await json('uploads', { submissionId: envelope.submissionId, screenshot });
      const existing = receipt(ticket);
      if (existing) return existing;
      if (typeof ticket.uploadId !== 'string' || !ticket.uploadId || typeof ticket.url !== 'string' || typeof ticket.expiresAt !== 'string' || !Number.isFinite(Date.parse(ticket.expiresAt)) || !ticket.fields || typeof ticket.fields !== 'object' || Array.isArray(ticket.fields)) throw new Error('Invalid Relay upload ticket.');
      const multipart = new FormData();
      for (const [name, value] of Object.entries(ticket.fields)) {
        if (typeof value !== 'string') throw new Error('Invalid Relay upload field.');
        multipart.append(name, value);
      }
      multipart.append('file', { uri: image.uri, type: image.mimeType, name: `${envelope.submissionId}.png` } as unknown as Blob);
      await request(httpURL(ticket.url), { method: 'POST', body: multipart }, signal, false);
      uploadId = ticket.uploadId;
    }
    const metadata = { ...envelope, ...(screenshot ? { screenshot, uploadId } : {}) };
    let response: Record<string, unknown>;
    if (parts) {
      const multipart = new FormData();
      for (const [name, value] of parts) multipart.append(name, typeof value === 'string' ? value : value as unknown as Blob);
      const { data: _data, ...withoutData } = metadata;
      const encoded = JSON.stringify(withoutData);
      if (utf8ByteSize(encoded) > 128 * 1024) throw new TransportError('delivery', 'Relay metadata exceeds 128 KiB.');
      multipart.append('_relay_metadata', encoded);
      response = await request(endpoint, { method: 'POST', headers: { 'X-Relay-Key': key }, body: multipart }, signal);
    } else response = await json('', metadata);
    const accepted = receipt(response);
    if (!accepted) throw new Error('Missing Relay receipt.');
    return accepted;
  } catch (error) {
    if (error instanceof TransportError) throw error;
    throw new TransportError('delivery', 'Could not submit to Relay. Retry with the same submissionId.');
  }
}
