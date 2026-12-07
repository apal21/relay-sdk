import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { deliver, type Envelope, type Screenshot } from '../src/delivery';
import { createClient } from '../src/client';
import { androidBridge, installAndroidTransport, platform, runtime, uriTransport, URIFormData, type MultipartOptions } from './form-data';
const endpoint = 'https://api.example.test/v1/sdk/teams/team/relays/contact';
const envelope: Envelope = { schemaVersion: 2, submissionId: '00000000-0000-4000-8000-000000000001', invokedAt: '2026-11-30T00:00:00Z', kind: 'data', data: { count: 0, checked: false },
  app: { id: 'app.example' }, sdk: { name: 'relay-react-native', version: '0.1.0', platform: 'react-native' }, device: {}, context: {} };
const image: Screenshot = { uri: 'file:///private/relay.png', mimeType: 'image/png', width: 200, height: 100, byteSize: 1000 };
const accepted = { receipt: { id: 'event-1', submissionId: envelope.submissionId, receivedAt: '2026-11-30T00:01:00Z' } };
const ticket = { uploadId: 'upload-1', url: 'https://bucket.example.test/', fields: { key: 'private.png', policy: 'signed' }, expiresAt: '2026-11-30T00:02:00Z' };
function network(t: TestContext, responses: (unknown | (() => Promise<Response>))[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const original = globalThis.FormData; globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; delete runtime[uriTransport]; });
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init }); assert.equal(init.method, 'POST'); const value = responses.shift();
    if (typeof value === 'function') return value();
    if (value instanceof Error) throw value;
    return Response.json(value ?? {});
  });
  runtime[uriTransport] = globalThis.fetch;
  installAndroidTransport(t, globalThis.fetch);
  return calls;
}
const signal = () => new AbortController().signal;

test('text-only sends raw envelope in one request', async t => {
  const calls = network(t, [accepted]); assert.deepEqual(await deliver(endpoint, 'pk_test', envelope, undefined, signal()), accepted.receipt);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, endpoint); assert.deepEqual(JSON.parse(calls[0].init.body as string), envelope);
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.equal(calls[0].init.credentials, 'omit'); assert.equal(calls[0].init.redirect, 'error');
});
test('PNG uses native URI multipart with no key on the storage request', async t => {
  const calls = network(t, [ticket, {}, accepted]);
  await deliver(endpoint, 'pk_test', envelope, image, signal());
  assert.deepEqual(calls.map(call => call.url), [`${endpoint}/uploads`, ticket.url, endpoint]);
  const parts = calls[1].init.body as unknown as URIFormData;
  assert.deepEqual(parts.parts.at(-1), ['file', { uri: image.uri, type: 'image/png', name: `${envelope.submissionId}.png`, byteSize: image.byteSize }]);
  assert.deepEqual(calls[1].init.headers, {});
  const finalized = JSON.parse(calls[2].init.body as string); assert.equal(finalized.uploadId, ticket.uploadId); assert.equal(finalized.screenshot.byteSize, image.byteSize);
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.deepEqual(calls[2].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.ok(!JSON.stringify(finalized).includes('file:///'));
});
test('Expo-style global fetch cannot replace URI multipart transport', async t => {
  const calls = network(t, [ticket, {}, accepted]); const jsonFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => { assert.ok(!(init?.body instanceof FormData)); return jsonFetch(url, init); });
  await deliver(endpoint, 'pk_test', envelope, image, signal()); assert.equal(calls.length, 3);
});
test('caller multipart fields/files stay separate from SDK metadata and screenshot upload', async t => {
  const calls = network(t, [ticket, {}, accepted]);
  const file = { uri: 'file:///cache/user.txt', name: 'user.txt', type: 'text/plain' };
  const parts: [string, string | typeof file][] = [['tag', 'one'], ['tag', 'two'], ['attachment', file]];
  await deliver(endpoint, 'pk_test', envelope, image, signal(), parts, [12]);
  assert.deepEqual(calls.map(call => call.url), [`${endpoint}/uploads`, ticket.url, endpoint]);
  const body = calls[2].init.body as unknown as URIFormData;
  assert.deepEqual(body.parts.slice(0, 3), [...parts.slice(0, 2), ['attachment', { ...file, byteSize: 12 }]]); assert.equal(body.parts.length, 4);
  const metadata = JSON.parse(body.parts.at(-1)![1] as string);
  assert.equal(body.parts.at(-1)![0], '_relay_metadata'); assert.equal(Object.hasOwn(metadata, 'data'), false);
  assert.equal(metadata.uploadId, ticket.uploadId); assert.equal(metadata.screenshot.byteSize, image.byteSize);
  assert.deepEqual(calls[2].init.headers, { 'X-Relay-Key': 'pk_test' });
  assert.equal(Object.hasOwn(calls[2].init.headers!, 'Content-Type'), false);
  assert.equal(parts.length, 3); assert.equal(file.uri, 'file:///cache/user.txt');
});
test('iOS multipart keeps its existing headers and inferred boundary', async t => {
  const calls = network(t, [ticket, {}, accepted]);
  platform.OS = 'ios'; t.after(() => { platform.OS = 'android'; });
  await deliver(endpoint, 'pk_test', envelope, image, signal(), [['message', 'Keep multipart']]);
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.equal(calls[1].init.headers, undefined);
  assert.deepEqual(calls[2].init.headers, { 'X-Relay-Key': 'pk_test' });
  assert.equal(Object.hasOwn(calls[2].init.headers!, 'Content-Type'), false);
});
test('a failed caller multipart upload does not silently retry or turn files into JSON', async t => {
  const calls = network(t, [new Error('Interrupted multipart')]);
  const parts: [string, string][] = [['message', 'preserve']];
  await assert.rejects(deliver(endpoint, 'pk_test', envelope, undefined, signal(), parts), /same submissionId/);
  assert.equal(calls.length, 1); assert.ok(calls[0].init.body instanceof URIFormData); assert.deepEqual(parts, [['message', 'preserve']]);
});
test('receipt-only upload response returns without upload or finalize', async t => {
  const calls = network(t, [accepted]);
  assert.deepEqual(await deliver(endpoint, 'pk_test', envelope, image, signal()), accepted.receipt); assert.equal(calls.length, 1);
});
test('malformed or mismatched receipts cannot report success', async t => {
  for (const value of [{}, { receipt: { ...accepted.receipt, submissionId: 'wrong' } }, { receipt: { ...accepted.receipt, id: '' } }, { receipt: { ...accepted.receipt, receivedAt: 'invalid' } }]) {
    network(t, [value]); await assert.rejects(deliver(endpoint, 'pk_test', envelope, undefined, signal()));
  }
});
test('upload rejection retains the selected image as a failure and does not finalize', async t => {
  const calls = network(t, [ticket, new Error('Storage failed')]);
  await assert.rejects(deliver(endpoint, 'pk_test', envelope, image, signal())); assert.equal(calls.length, 2);
});
test('oversize screenshot fails before obtaining a ticket', async t => {
  const calls = network(t, []);
  await assert.rejects(deliver(endpoint, 'pk_test', envelope, { ...image, byteSize: 8 * 1024 * 1024 + 1 }, signal()), /8 MiB/); assert.equal(calls.length, 0);
});
test('cancellation during URI upload prevents final acceptance', async t => {
  const controller = new AbortController();
  const calls = network(t, [ticket, async () => { controller.abort(); return Response.json({}); }]);
  await assert.rejects(deliver(endpoint, 'pk_test', envelope, image, controller.signal)); assert.equal(calls.length, 2); assert.equal(calls[1].init.signal?.aborted, true);
});
test('invalid screenshot descriptors and upload URLs fail without leaking credentials', async t => {
  for (const value of [{ ...image, uri: 'https://image.example' }, { ...image, width: 0 }, { ...image, byteSize: NaN }]) {
    const calls = network(t, []); await assert.rejects(deliver(endpoint, 'pk_test', envelope, value, signal())); assert.equal(calls.length, 0);
  }
  const calls = network(t, [{ ...ticket, url: 'https://user:password@bucket.example.test' }]);
  await assert.rejects(deliver(endpoint, 'pk_test', envelope, image, signal())); assert.equal(calls.length, 1);
});

test('client keeps the native file alive through upload and durable finalization', async t => {
  let finalize!: (value: Response) => void;
  let finalized = false; let releases = 0; let ids = 0;
  const calls = network(t, [
    ticket, {},
    async () => { finalized = true; return new Promise<Response>(resolve => { finalize = resolve; }); },
  ]);
  const client = createClient({
    getAppId: () => 'app.example',
    createId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    collect: async () => JSON.stringify({ app: envelope.app, device: {} }),
    inspectFiles: async () => JSON.stringify({ attachments: [] }),
    capture: async () => JSON.stringify(image),
    release: async () => { releases++; },
  }, { appId: 'app.example', teamId: 'team', relayId: 'contact', publishableKey: 'pk_test', baseUrl: 'https://api.example.test' });
  const pending = client.send({ message: 'Keep the PNG until acceptance' });
  for (let index = 0; index < 20 && !finalized; index++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(finalized, true); assert.equal(releases, 0); assert.equal(calls.length, 3);
  const id = JSON.parse(calls[2].init.body as string).submissionId;
  finalize(Response.json({ receipt: { ...accepted.receipt, submissionId: id } }));
  await pending; assert.equal(releases, 1);
});

for (const reason of ['abort', 'destroy', 'timeout'] as const) test(`client ${reason} retains its PNG until the Android multipart promise settles`, async t => {
  if (reason === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = network(t, [ticket]);
  let finish!: (value: string) => void; let uploaded = false; let cancelled = 0; let releases = 0; let ids = 0;
  runtime[androidBridge] = {
    uploadMultipart(value) { const options = JSON.parse(value) as MultipartOptions; uploaded = true; assert.equal(options.parts.at(-1)![0], 'file'); return new Promise(resolve => { finish = resolve; }); },
    cancelMultipart() { cancelled++; },
  };
  const client = createClient({
    getAppId: () => 'app.example', createId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    collect: async () => JSON.stringify({ app: envelope.app, device: {} }), inspectFiles: async () => JSON.stringify({ attachments: [] }),
    capture: async () => JSON.stringify(image), release: async () => { releases++; },
  }, { appId: 'app.example', teamId: 'team', relayId: 'contact', publishableKey: 'pk_test', baseUrl: 'https://api.example.test' });
  const controller = new AbortController(); let settled = false;
  const pending = client.send({}, { signal: controller.signal });
  void pending.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(pending, error => { assert.equal((error as { code: string }).code, reason === 'timeout' ? 'delivery' : 'cancelled'); return true; });
  for (let index = 0; index < 20 && !uploaded; index++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploaded, true);
  if (reason === 'abort') controller.abort(); else if (reason === 'destroy') client.destroy(); else t.mock.timers.tick(30_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelled, 1); assert.equal(releases, 0); assert.equal(settled, false); assert.equal(calls.length, 1);
  finish(JSON.stringify({ status: 204, body: '' })); await rejected;
  assert.equal(releases, 1); assert.equal(calls.length, 1); client.destroy();
});
