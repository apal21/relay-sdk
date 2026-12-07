import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidMultipart } from '../src/android-multipart';
import { androidBridge, runtime, type MultipartOptions } from './form-data';

const url = 'https://upload.example.test/content';
const file = { uri: 'content://provider/file', name: 'folder/résumé%20 "file".txt', type: 'text/plain', byteSize: 0 };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Android bridge preserves repeated fields and zero-byte files, encoding only filenames once', async t => {
  const calls: MultipartOptions[] = [];
  runtime[androidBridge] = {
    async uploadMultipart(value) { calls.push(JSON.parse(value)); return JSON.stringify({ status: 201, body: '{}', protocol: 'http/1.1' }); },
    cancelMultipart() { assert.fail('Completed upload must not be cancelled.'); },
  };
  t.after(() => { delete runtime[androidBridge]; });
  const parts: Parameters<typeof androidMultipart>[2] = [['tag', 'one%20'], ['tag', 'two'], ['file', file]];
  const response = await androidMultipart(url, { 'X-Relay-Key': 'pk_test' }, parts, new AbortController().signal, 40_000);
  assert.equal(response.status, 201); assert.equal(response.protocol, 'http/1.1');
  assert.match(calls[0].requestId, /^[0-9a-f-]{36}$/i); assert.equal(calls[0].timeoutMs, 30_000);
  assert.deepEqual(calls[0].headers, { 'X-Relay-Key': 'pk_test' });
  assert.deepEqual(calls[0].parts, [['tag', 'one%20'], ['tag', 'two'], ['file', { ...file, name: encodeURIComponent(file.name.replace(/\//g, '_')) }]]);
  assert.equal(file.name, 'folder/résumé%20 "file".txt'); assert.equal(parts[0][1], 'one%20');
});

test('abort cancels native after start and retains ownership until actual settlement', async t => {
  const controller = new AbortController(); const events: string[] = [];
  let finish!: (value: string) => void;
  runtime[androidBridge] = {
    uploadMultipart() { events.push('start'); return new Promise(resolve => { finish = resolve; }); },
    cancelMultipart() { events.push('cancel'); },
  };
  t.after(() => { delete runtime[androidBridge]; });
  let settled = false;
  const pending = androidMultipart(url, {}, [['file', file]], controller.signal, 100);
  void pending.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(pending, /cancelled or expired/);
  controller.abort();
  await flush(); assert.deepEqual(events, ['start', 'cancel']); assert.equal(settled, false);
  controller.abort(); assert.deepEqual(events, ['start', 'cancel']);
  finish(JSON.stringify({ status: 204, body: '' })); await rejected;
  assert.equal(settled, true);
});

test('cancellation during the native bridge call is applied after the request exists', async t => {
  const controller = new AbortController(); const events: string[] = [];
  runtime[androidBridge] = {
    uploadMultipart() { events.push('start'); controller.abort(); return Promise.resolve(JSON.stringify({ status: 204, body: '' })); },
    cancelMultipart() { events.push('cancel'); },
  };
  t.after(() => { delete runtime[androidBridge]; });
  await assert.rejects(androidMultipart(url, {}, [], controller.signal), /cancelled or expired/);
  assert.deepEqual(events, ['start', 'cancel']);
});

test('aborted uploads and invalid file sizes never start native work', async t => {
  runtime[androidBridge] = { uploadMultipart() { assert.fail('Must not start.'); }, cancelMultipart() {} };
  t.after(() => { delete runtime[androidBridge]; });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(androidMultipart(url, {}, [], controller.signal));
  for (const byteSize of [-1, NaN, 1.5]) await assert.rejects(androidMultipart(url, {}, [['file', { ...file, byteSize }]], new AbortController().signal));
});

test('malformed and oversized native responses cannot report acceptance', async t => {
  let result = '';
  runtime[androidBridge] = { async uploadMultipart() { return result; }, cancelMultipart() {} };
  t.after(() => { delete runtime[androidBridge]; });
  for (const response of ['not JSON', null, [], { status: 600, body: '' }, { status: 200, body: 'é'.repeat(32769) }, { status: 200, body: '', protocol: 1 }]) {
    result = typeof response === 'string' ? response : JSON.stringify(response);
    await assert.rejects(androidMultipart(url, {}, [], new AbortController().signal));
  }
});
