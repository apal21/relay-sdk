import { utf8ByteSize } from './payload';
import type { JSONValue, RelayReceipt } from './types';
import type { FormPart } from './data';
import type { AndroidMultipartPart } from './android-multipart';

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
  constructor(readonly code: 'delivery' | 'screenshot-too-large', message: string) { super(message); }
}

export function screenshotDescriptor(image: Screenshot | undefined): Omit<Screenshot, 'uri'> | undefined {
  if (!image) return undefined;
  if (!Number.isSafeInteger(image.byteSize) || image.byteSize <= 0 || image.mimeType !== 'image/png' || !Number.isSafeInteger(image.width) || image.width <= 0 || !Number.isSafeInteger(image.height) || image.height <= 0 || !image.uri.startsWith('file://')) throw new Error('Invalid native screenshot.');
  if (image.byteSize > 8 * 1024 * 1024) throw new TransportError('screenshot-too-large', 'Screenshot exceeds 8 MiB. Retry with screenshot: false and the same submissionId.');
  return { mimeType: image.mimeType, width: image.width, height: image.height, byteSize: image.byteSize };
}

export function httpURL(value: string, base = false): string {
  const url = new URL(value);
  if (!/^https?:\/\//i.test(value) || !/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password || url.href.includes('#') || (base && url.href.includes('?'))) {
    throw new TypeError('Relay requires an HTTP(S) URL without credentials, fragments or a base query.');
  }
  return base ? url.href.replace(/\/+$/, '') : url.href;
}

function aborted(signal: AbortSignal) { if (signal.aborted) throw new Error('Relay submission cancelled.'); }
async function request(url: string, init: RequestInit, signal: AbortSignal, json = true, nativeParts?: () => AndroidMultipartPart[]): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => { try { controller.abort(); } catch { /* Device cancellation must not escape a timer or listener. */ } };
  if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 30_000);
  try {
    aborted(controller.signal);
    const multipart = init.body instanceof FormData;
    let status: number;
    let text: string;
    if (multipart && require('react-native').Platform.OS === 'android') {
      if (!nativeParts) throw new Error('Missing Relay upload parts.');
      const { androidMultipart } = require('./android-multipart') as typeof import('./android-multipart');
      const response = await androidMultipart(url, (init.headers ?? {}) as Record<string, string>, nativeParts(), controller.signal);
      status = response.status; text = response.body;
    } else {
      // iOS keeps RN's installed URI transport rather than an Expo replacement.
      const transport: typeof fetch = multipart ? require('react-native/Libraries/Network/fetch').fetch : fetch;
      const response = await transport(url, { ...init, signal: controller.signal, credentials: 'omit', redirect: 'error' });
      status = response.status;
      aborted(controller.signal);
      if (!response.ok) throw new Error('Relay request failed.');
      text = json ? await response.text() : '';
    }
    aborted(controller.signal);
    if (status < 200 || status >= 300) throw new Error('Relay request failed.');
    if (!json) return {};
    aborted(controller.signal);
    if (utf8ByteSize(text) > 64 * 1024) throw new Error('Relay response is too large.');
    const result: unknown = JSON.parse(text);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid Relay response.');
    return result as Record<string, unknown>;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

export async function deliver(endpoint: string, key: string, envelope: Envelope, image: Screenshot | undefined, signal: AbortSignal, parts?: FormPart[], attachmentSizes?: number[]): Promise<RelayReceipt> {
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
    const screenshot = screenshotDescriptor(image);
    if (image) {
      const ticket = await json('uploads', { submissionId: envelope.submissionId, screenshot });
      const existing = receipt(ticket);
      if (existing) return existing;
      if (typeof ticket.uploadId !== 'string' || !ticket.uploadId || typeof ticket.url !== 'string' || typeof ticket.expiresAt !== 'string' || !Number.isFinite(Date.parse(ticket.expiresAt)) || !ticket.fields || typeof ticket.fields !== 'object' || Array.isArray(ticket.fields)) throw new Error('Invalid Relay upload ticket.');
      const multipart = new FormData();
      const nativeParts: AndroidMultipartPart[] = [];
      for (const [name, value] of Object.entries(ticket.fields)) {
        if (typeof value !== 'string') throw new Error('Invalid Relay upload field.');
        multipart.append(name, value);
        nativeParts.push([name, value]);
      }
      multipart.append('file', { uri: image.uri, type: image.mimeType, name: `${envelope.submissionId}.png` } as unknown as Blob);
      nativeParts.push(['file', { uri: image.uri, type: image.mimeType, name: `${envelope.submissionId}.png`, byteSize: image.byteSize }]);
      await request(httpURL(ticket.url), { method: 'POST', body: multipart }, signal, false, () => nativeParts);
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
      response = await request(endpoint, { method: 'POST', headers: { 'X-Relay-Key': key }, body: multipart }, signal, true, () => {
        let fileIndex = 0;
        const nativeParts: AndroidMultipartPart[] = parts.map(([name, value]) => [name, typeof value === 'string' ? value : { ...value, byteSize: attachmentSizes?.[fileIndex++]! }]);
        nativeParts.push(['_relay_metadata', encoded]);
        return nativeParts;
      });
    } else response = await json('', metadata);
    const accepted = receipt(response);
    if (!accepted) throw new Error('Missing Relay receipt.');
    return accepted;
  } catch (error) {
    if (error instanceof TransportError) throw error;
    throw new TransportError('delivery', 'Could not submit to Relay. Retry with the same submissionId.');
  }
}
