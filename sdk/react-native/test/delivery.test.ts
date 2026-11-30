import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { deliver, loadSettings, type Envelope, type Screenshot } from '../src/delivery';
import { runtime, uriTransport, URIFormData } from './form-data';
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
    calls.push({ url: String(url), init }); const value = responses.shift();
    if (typeof value === 'function') return value();
    if (value instanceof Error) throw value;
    return Response.json(value ?? {});
  });
  runtime[uriTransport] = globalThis.fetch;
  return calls;
}
const signal = () => new AbortController().signal;

test('text-only sends raw envelope in one request', async t => {
  const calls = network(t, [accepted]); assert.deepEqual(await deliver(endpoint, 'pk_test', envelope, undefined, signal()), accepted.receipt);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, endpoint); assert.deepEqual(JSON.parse(calls[0].init.body as string), envelope);
  assert.equal(calls[0].init.credentials, 'omit'); assert.equal(calls[0].init.redirect, 'error');
});
test('PNG uses native URI multipart with no key on the storage request', async t => {
  const calls = network(t, [ticket, {}, accepted]);
  await deliver(endpoint, 'pk_test', envelope, image, signal());
  assert.deepEqual(calls.map(call => call.url), [`${endpoint}/uploads`, ticket.url, endpoint]);
  const parts = calls[1].init.body as unknown as URIFormData;
  assert.deepEqual(parts.parts.at(-1), ['file', { uri: image.uri, type: 'image/png', name: `${envelope.submissionId}.png` }]);
  assert.equal(calls[1].init.headers, undefined);
  const finalized = JSON.parse(calls[2].init.body as string); assert.equal(finalized.uploadId, ticket.uploadId); assert.equal(finalized.screenshot.byteSize, image.byteSize);
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.deepEqual(calls[2].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.ok(!JSON.stringify(finalized).includes('file:///'));
});
test('Expo-style global fetch cannot replace URI multipart transport', async t => {
  const calls = network(t, [ticket, {}, accepted]); const jsonFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init) => { assert.ok(!(init?.body instanceof FormData)); return jsonFetch(url, init); });
  await deliver(endpoint, 'pk_test', envelope, image, signal()); assert.equal(calls.length, 3);
});
test('caller multipart fields/files stay separate from SDK metadata and screenshot upload', async t => {
  const calls = network(t, [ticket, {}, accepted]);
  const file = { uri: 'file:///cache/user.txt', name: 'user.txt', type: 'text/plain' };
  const parts: [string, string | typeof file][] = [['tag', 'one'], ['tag', 'two'], ['attachment', file]];
  await deliver(endpoint, 'pk_test', envelope, image, signal(), parts);
  assert.deepEqual(calls.map(call => call.url), [`${endpoint}/uploads`, ticket.url, endpoint]);
  const body = calls[2].init.body as unknown as URIFormData;
  assert.deepEqual(body.parts.slice(0, 3), parts); assert.equal(body.parts.length, 4);
  const metadata = JSON.parse(body.parts.at(-1)![1] as string);
  assert.equal(body.parts.at(-1)![0], '_relay_metadata'); assert.equal(Object.hasOwn(metadata, 'data'), false);
  assert.equal(metadata.uploadId, ticket.uploadId); assert.equal(metadata.screenshot.byteSize, image.byteSize);
  assert.deepEqual(calls[2].init.headers, { 'X-Relay-Key': 'pk_test' });
  assert.equal(Object.hasOwn(calls[2].init.headers!, 'Content-Type'), false);
  assert.equal(parts.length, 3); assert.equal(file.uri, 'file:///cache/user.txt');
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
test('configuration requires schema version 2 and both booleans', async t => {
  for (const value of [{ schemaVersion: 1, enabled: true, screenshotEnabled: false }, { schemaVersion: 2, enabled: true }, { schemaVersion: 2, enabled: 'yes', screenshotEnabled: false }]) {
    network(t, [value]); await assert.rejects(loadSettings(endpoint, 'pk_test', signal()), /configuration/);
  }
});
test('optional backend upload limits require all nonnegative safe integer values', async t => {
  const settings = { schemaVersion: 2, enabled: true, screenshotEnabled: false };
  for (const uploadLimits of [null, [], {}, { maxFiles: 1, maxFileBytes: 1 }, { maxFiles: -1, maxFileBytes: 1, maxTotalFileBytes: 1 }, { maxFiles: 1, maxFileBytes: 1.5, maxTotalFileBytes: 1 }, { maxFiles: 1, maxFileBytes: 1, maxTotalFileBytes: Number.MAX_SAFE_INTEGER + 1 }]) {
    network(t, [{ ...settings, uploadLimits }]); await assert.rejects(loadSettings(endpoint, 'pk_test', signal()), /configuration/);
  }
  const uploadLimits = { maxFiles: 0, maxFileBytes: 0, maxTotalFileBytes: 0 };
  network(t, [{ ...settings, uploadLimits }]); assert.deepEqual((await loadSettings(endpoint, 'pk_test', signal())).uploadLimits, uploadLimits);
  network(t, [settings]); assert.deepEqual((await loadSettings(endpoint, 'pk_test', signal())).uploadLimits, { maxFiles: 10, maxFileBytes: 3145728, maxTotalFileBytes: 3145728 });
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
  const { createClient } = await import('../src/client');
  let finalize!: (value: Response) => void;
  let finalized = false; let releases = 0; let ids = 0;
  const calls = network(t, [
    { schemaVersion: 2, enabled: true, screenshotEnabled: true }, ticket, {},
    async () => { finalized = true; return new Promise<Response>(resolve => { finalize = resolve; }); },
  ]);
  const client = createClient({
    createId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    collect: async () => JSON.stringify({ app: envelope.app, device: {} }),
    inspectFiles: async () => JSON.stringify({ attachments: [] }),
    capture: async () => JSON.stringify(image),
    release: async () => { releases++; },
  }, { appId: 'app.example', teamId: 'team', relayId: 'contact', publishableKey: 'pk_test', baseUrl: 'https://api.example.test' });
  const pending = client.send({ message: 'Keep the PNG until acceptance' });
  for (let index = 0; index < 20 && !finalized; index++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(finalized, true); assert.equal(releases, 0); assert.equal(calls.length, 4);
  const id = JSON.parse(calls[3].init.body as string).submissionId;
  finalize(Response.json({ receipt: { ...accepted.receipt, submissionId: id } }));
  await pending; assert.equal(releases, 1);
});
