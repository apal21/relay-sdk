import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createDelivery, ScreenshotTooLargeError } from '../src/delivery';
import type { FeedbackDelivery, FeedbackReport } from '../src/types';

const configuration: FeedbackDelivery = { baseUrl: 'https://api.example.test/', projectId: 'project', triggerId: 'form', publishableKey: 'pk_example' };
const report = (): FeedbackReport => ({
  type: 'form',
  id: 'c546c5e0-8145-44a9-80e6-cd3c25aebbe3', invokedAt: '2026-11-28T00:00:00Z', trigger: 'code', message: 'Broken button',
  app: { id: 'example.app' }, sdk: { name: 'feedback-react-native', version: '0.1.0', platform: 'react-native' }, device: {}, context: {},
});
const imageReport = (): FeedbackReport => ({ ...report(), screenshot: { uri: 'file:///private/feedback.png', mimeType: 'image/png', width: 200, height: 100, byteSize: 1234 } });
const receipt = (id = report().id) => ({ receipt: { eventId: 'event-1', reportId: id, receivedAt: '2026-11-28T00:01:00Z' } });
const ticket = { uploadId: 'upload-1', url: 'https://bucket.example.test/', fields: { key: 'object.png', policy: 'signed-policy' }, expiresAt: '2026-11-28T00:10:00Z' };
const response = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
class URIFormData {
  parts: [string, unknown][] = [];
  append(name: string, value: unknown) { this.parts.push([name, value]); }
}
function network(t: TestContext, responses: (Response | Error | (() => Promise<Response>))[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const original = globalThis.FormData;
  globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; });
  t.mock.method(globalThis, 'fetch', async (input: unknown, init: RequestInit) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next();
    assert.ok(next, 'unexpected request');
    return next;
  });
  return calls;
}
const signal = () => new AbortController().signal;

test('text-only delivery uses one API request and omits transport-only image data', async t => {
  const calls = network(t, [response(receipt())]);
  const cancellation = signal();
  await createDelivery(configuration)(report(), { signal: cancellation });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.example.test/v1/sdk/projects/project/triggers/form');
  assert.deepEqual(JSON.parse(calls[0].init.body as string), report());
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Feedback-Key': 'pk_example' });
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.signal?.aborted, false);
});

test('multipart sends the temporary URI directly, keeping the API key off the storage request', async t => {
  const calls = network(t, [response(ticket), response(undefined), response(receipt())]);
  const cancellation = signal(); const value = imageReport();
  await createDelivery(configuration)(value, { signal: cancellation });
  assert.equal(calls.length, 3);
  const descriptor = { mimeType: 'image/png', width: 200, height: 100, byteSize: 1234 };
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { reportId: value.id, screenshot: descriptor });
  assert.equal(calls[1].url, ticket.url);
  assert.equal(calls[1].init.headers, undefined);
  assert.deepEqual((calls[1].init.body as unknown as URIFormData).parts, [
    ['key', 'object.png'], ['policy', 'signed-policy'], ['file', { uri: value.screenshot!.uri, type: 'image/png', name: `${value.id}.png` }],
  ]);
  assert.deepEqual(JSON.parse(calls[2].init.body as string), { ...report(), screenshot: descriptor, uploadId: 'upload-1' });
  for (const { url, init } of calls) {
    assert.ok(url.startsWith('https://'), 'file URI must never be fetched');
    assert.equal(init.signal?.aborted, false);
  }
});

test('duplicate upload receipts finish without another multipart or event request', async t => {
  const calls = network(t, [response({ alreadyAccepted: true, ...receipt() })]);
  await createDelivery(configuration)(imageReport(), { signal: signal() });
  assert.equal(calls.length, 1);
});

test('failed storage uploads do not submit events or automatically retry', async t => {
  const calls = network(t, [response(ticket), response({}, false)]);
  await assert.rejects(createDelivery(configuration)(imageReport(), { signal: signal() }));
  assert.equal(calls.length, 2);
});

test('lost event responses retain the report ID and retry through the server duplicate receipt', async t => {
  const calls = network(t, [response(ticket), response({}), new Error('connection lost'), response({ alreadyAccepted: true, ...receipt() })]);
  const value = imageReport(); const send = createDelivery(configuration);
  await assert.rejects(send(value, { signal: signal() }), /connection lost/);
  await send(value, { signal: signal() });
  assert.equal(calls.length, 4);
  assert.equal(JSON.parse(calls[0].init.body as string).reportId, value.id);
  assert.equal(JSON.parse(calls[3].init.body as string).reportId, value.id);
});

test('8 MiB preflight uses native byteSize without reading the URI and supports text-only retry', async t => {
  const calls = network(t, [response(receipt())]);
  const value = imageReport(); value.screenshot!.byteSize = 8 * 1024 * 1024 + 1;
  const send = createDelivery(configuration);
  await assert.rejects(send(value, { signal: signal() }), ScreenshotTooLargeError);
  assert.equal(calls.length, 0);
  delete value.screenshot;
  await send(value, { signal: signal() });
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].init.body as string).id, value.id);
});

test('cancellation prevents follow-up requests even if a mock network resolves after abort', async t => {
  const controller = new AbortController();
  const calls = network(t, [async () => { controller.abort(); return response(ticket); }]);
  await assert.rejects(createDelivery(configuration)(imageReport(), { signal: controller.signal }));
  assert.equal(calls.length, 1);
  await assert.rejects(createDelivery(configuration)(report(), { signal: controller.signal }));
  assert.equal(calls.length, 1);
});

test('configuration and malformed responses fail without false successful acknowledgement', async t => {
  const calls = network(t, [response({ ...ticket, fields: { policy: 42 } }), response(receipt('another-report'))]);
  for (const change of [{ baseUrl: 'file:///private' }, { baseUrl: 'https://user:pass@example.test' }, { baseUrl: 'https://api.example.test/?key=x' }, { triggerId: '' }, { publishableKey: 'bad\nkey' }, { timeoutMs: 0 }, { timeoutMs: Infinity }]) {
    assert.throws(() => createDelivery({ ...configuration, ...change }));
  }
  await assert.rejects(createDelivery(configuration)(imageReport(), { signal: signal() }), /upload field/);
  await assert.rejects(createDelivery(configuration)(report(), { signal: signal() }), /receipt/);
  const missingSize = imageReport(); delete (missingSize.screenshot as Partial<NonNullable<FeedbackReport['screenshot']>>).byteSize;
  await assert.rejects(createDelivery(configuration)(missingSize, { signal: signal() }), /size/);
  assert.equal(calls.length, 2);
});

test('hosted request timeout also covers JSON response bodies and leaves caller cancellation untouched', async t => {
  const controller = new AbortController();
  let requestSignal: AbortSignal | undefined;
  let removed = 0;
  const original = controller.signal.removeEventListener.bind(controller.signal);
  t.mock.method(controller.signal, 'removeEventListener', (...args: Parameters<AbortSignal['removeEventListener']>) => { removed++; original(...args); });
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requestSignal = init.signal as AbortSignal;
    return { ok: true, json: () => new Promise((_resolve, reject) => {
      requestSignal!.addEventListener('abort', () => reject(requestSignal!.reason), { once: true });
    }) } as Response;
  });
  await assert.rejects(createDelivery({ ...configuration, timeoutMs: 10 })(report(), { signal: controller.signal }), /timed out/);
  assert.equal(requestSignal?.aborted, true);
  assert.equal(controller.signal.aborted, false);
  assert.equal(removed, 1);
});
