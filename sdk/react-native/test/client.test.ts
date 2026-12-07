import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createClient, type NativeBridge } from '../src/client';
import { RelaySendError } from '../src/errors';
import type { RelayConfiguration, RelayReceipt, RelayReplayProvider, RelayReplayLease } from '../src/types';
import { installAndroidTransport, runtime, uriTransport, URIFormData } from './form-data';

const configuration: RelayConfiguration = { appId: 'app.example', teamId: 'team', relayId: 'contact', publishableKey: 'pk_example', screenshot: false };
const defaultLimits = { maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024 };
const tick = () => new Promise(resolve => setImmediate(resolve));
function mock() {
  let index = 0;
  const calls: { method: string; value: string }[] = [];
  const native: NativeBridge = {
    getAppId: () => 'app.example',
    createId: () => `00000000-0000-4000-8000-${String(++index).padStart(12, '0')}`,
    async collect(value) { calls.push({ method: 'collect', value }); return JSON.stringify({ app: { id: JSON.parse(value).appId }, device: { memoryTotalBytes: 1234 } }); },
    async inspectFiles(value) { calls.push({ method: 'inspectFiles', value }); return JSON.stringify({ attachments: JSON.parse(value).attachmentURIs.map(() => 12) }); },
    async capture(value) { calls.push({ method: 'capture', value }); return 'null'; },
    async release(value) { calls.push({ method: 'release', value }); },
  };
  return { native, calls };
}
function network(t: TestContext) {
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    assert.equal(init.method, 'POST');
    const submission = JSON.parse(init.body instanceof URIFormData ? init.body.parts.find(([name]) => name === '_relay_metadata')![1] as string : init.body as string);
    return Response.json({ receipt: { id: 'event-1', submissionId: submission.submissionId, receivedAt: '2026-11-30T00:00:00Z' } });
  });
  runtime[uriTransport] = globalThis.fetch;
  installAndroidTransport(t, globalThis.fetch);
  t.after(() => { delete runtime[uriTransport]; });
  return calls;
}
function code(expected: string) {
  return (error: unknown) => {
    assert.ok(error instanceof RelaySendError); assert.equal(error.code, expected);
    assert.match(error.submissionId, /^[0-9a-f-]{36}$/); return true;
  };
}
function nativeFormData(t: TestContext) {
  const original = globalThis.FormData; globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; });
  return new URIFormData();
}
function replayMock(onAccepted?: (receipt: RelayReceipt) => void) {
  const scopes: Parameters<RelayReplayProvider['attach']>[0][] = [];
  const frozen: { submissionId: string; isRetry: boolean; allowed: boolean }[] = [];
  const accepted: RelayReceipt[] = [], cancelled: string[] = [];
  const leases = new Map<string, RelayReplayLease>();
  let detached = 0, cleared = 0, destroyed = 0;
  const provider: RelayReplayProvider = {
    attach(scope) {
      scopes.push(scope);
      return {
        freeze(submissionId, isRetry, allowed) {
          frozen.push({ submissionId, isRetry, allowed });
          let lease = leases.get(submissionId);
          if (!lease) {
            lease = {
              accepted(receipt) { accepted.push(receipt); return onAccepted?.(receipt); },
              cancel() { cancelled.push(submissionId); },
            };
            leases.set(submissionId, lease);
          }
          return lease;
        },
        detach() { detached++; },
      };
    },
    clear() { cleared++; },
    destroy() { destroyed++; },
  };
  return { provider, scopes, frozen, accepted, cancelled, leases,
    get detached() { return detached; }, get cleared() { return cleared; }, get destroyed() { return destroyed; } };
}

test('factory validates configuration and requires the native module', () => {
  assert.throws(() => createClient(null, configuration), /native module/);
  const m = mock();
  for (const changes of [{ appId: '' }, { teamId: undefined }, { teamId: '' }, { teamId: '.' }, { teamId: '..' }, { relayId: undefined }, { relayId: '' }, { relayId: '.' }, { relayId: '..' }, { relayId: 'x'.repeat(129) }, { publishableKey: 'two words' }, { screenshot: 'yes' }, { baseUrl: 'file:///tmp' }, { context: { bad: NaN } }, { replay: {} }]) {
    assert.throws(() => createClient(m.native, { ...configuration, ...changes } as never), TypeError);
  }
  assert.equal(m.calls.length, 0);
});

test('omitted app identity is read once before replay attaches and stays fixed for delivery', async t => {
  const calls = network(t), m = mock(), replay = replayMock(); let reads = 0;
  m.native.getAppId = () => { reads++; return 'native.example'; };
  const defaults = { ...configuration, replay: replay.provider }; delete defaults.appId;
  const relay = createClient(m.native, defaults);
  assert.equal(reads, 1); assert.equal(replay.scopes[0].appId, 'native.example');
  m.native.getAppId = () => { throw new Error('Identity changed after initialization'); };
  await relay.send({ message: 'Use the same identity' });
  assert.equal(JSON.parse(m.calls.find(call => call.method === 'collect')!.value).appId, 'native.example');
  assert.equal(JSON.parse(calls[0].init.body as string).app.id, 'native.example');
  relay.destroy();
});

test('explicit app identity is validated and never reads the native default', async t => {
  const calls = network(t), m = mock(); let reads = 0;
  Object.defineProperty(m.native, 'getAppId', { get() { reads++; throw new Error('Unavailable'); } });
  await createClient(m.native, { ...configuration, appId: ' custom.example ' }).send({});
  assert.equal(JSON.parse(calls[0].init.body as string).app.id, 'custom.example');
  for (const appId of ['', ' ', null, 42, 'x'.repeat(513)]) assert.throws(() => createClient(m.native, { ...configuration, appId } as never), TypeError);
  assert.equal(reads, 0);
});

test('failed or invalid native app identity falls back without preventing delivery', async t => {
  const calls = network(t), defaults = { ...configuration }; delete defaults.appId;
  for (const value of [undefined, null, 42, '', ' ', 'x'.repeat(513)]) {
    const m = mock(); m.native.getAppId = () => value as string;
    await createClient(m.native, defaults).send({});
    assert.equal(JSON.parse(calls.at(-1)!.init.body as string).app.id, 'unknown');
  }
  const throwing = mock(); throwing.native.getAppId = () => { throw new Error('Unavailable'); };
  await createClient(throwing.native, defaults).send({});
  assert.equal(JSON.parse(calls.at(-1)!.init.body as string).app.id, 'unknown');
  const olderBridge = mock(); delete (olderBridge.native as Partial<NativeBridge>).getAppId;
  await createClient(olderBridge.native, defaults).send({});
  assert.equal(JSON.parse(calls.at(-1)!.init.body as string).app.id, 'unknown');
});

test('base URLs reject empty delimiters without rejecting encoded path characters', async t => {
  const calls = network(t); const m = mock();
  for (const baseUrl of ['https://api.example.test/?', 'https://api.example.test/#', 'https:api.example.test']) {
    assert.throws(() => createClient(m.native, { ...configuration, baseUrl }), TypeError);
  }
  assert.equal(m.calls.length, 0); assert.equal(calls.length, 0);
  await createClient(m.native, { ...configuration, baseUrl: 'https://api.example.test/prefix%3F%23/' }).send({});
  assert.equal(calls[0].url, 'https://api.example.test/prefix%3F%23/v1/sdk/teams/team/relays/contact');
});

test('two configured clients post directly to their own immutable relay URL', async t => {
  const calls = network(t); const m = mock(); const initial = { ...configuration, relayId: ' contact ' };
  const relay = createClient(m.native, initial); const diagnostic = createClient(m.native, { ...configuration, relayId: 'diagnostic' });
  initial.relayId = 'changed-after-creation';
  await relay.send({ count: 0, consent: false, password: 'explicit user data', tags: ['a', 'b'] });
  await diagnostic.send('another value');
  assert.deepEqual(calls.map(call => call.init.method), ['POST', 'POST']);
  assert.equal(calls[0].url, 'https://api.feedbackrelay.app/v1/sdk/teams/team/relays/contact');
  assert.equal(calls[1].url, 'https://api.feedbackrelay.app/v1/sdk/teams/team/relays/diagnostic');
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_example' });
  const body = JSON.parse(calls[0].init.body as string);
  assert.equal(body.schemaVersion, 2); assert.equal(body.kind, 'data'); assert.equal(body.app.id, configuration.appId);
  assert.deepEqual(body.data, { count: 0, consent: false, password: 'explicit user data', tags: ['a', 'b'] });
  assert.equal(body.sdk.platform, 'react-native'); assert.equal(body.screenshot, undefined);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
});

test('diagnostics normalize errors, circular objects and secrets without changing raw send', async t => {
  const calls = network(t); const m = mock(); const relay = createClient(m.native, configuration);
  const error = Object.assign(new Error('Problem', { cause: new Error('Cause') }), { accessToken: 'private' });
  await relay.send(error);
  const body = JSON.parse(calls[0].init.body as string);
  assert.equal(body.kind, 'diagnostic'); assert.equal(body.data.type, 'error');
  assert.equal(body.data.value.message, 'Problem'); assert.equal(body.data.value.cause.message, 'Cause');
  assert.deepEqual(body.data.value.accessToken, { $type: 'redacted' });
  const object: Record<string, unknown> = {}; object.self = object;
  await relay.send(object);
  assert.deepEqual(JSON.parse(calls[1].init.body as string).data.value.self, { $ref: '#' });
});

test('unsupported values normalize automatically without invoking getters; JSON limits hard-fail', async t => {
  const calls = network(t); const m = mock(); const relay = createClient(m.native, configuration);
  let getters = 0; const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  for (const value of [cycle, new Error('No'), { get value() { getters++; return 1; } }, { value: undefined }]) {
    await relay.send(value);
  }
  assert.equal(getters, 0); assert.equal(calls.length, 4);
  for (const value of [{ text: 'x'.repeat(65536) }, Array.from({ length: 10001 }, () => 0)]) await assert.rejects(relay.send(value), code('invalid-data'));
  assert.equal(calls.length, 4); assert.equal(m.calls.filter(call => call.method === 'collect').length, 4);
});
test('oversize arrays reject before own-key allocation, normalization or native inspection', async t => {
  const calls = network(t); const m = mock(); let enumerated = false;
  const input = new Proxy(Array(10001), { ownKeys() { enumerated = true; throw new Error('Must not enumerate this array'); } });
  await assert.rejects(createClient(m.native, configuration).send(input), code('invalid-data'));
  assert.equal(enumerated, false); assert.equal(calls.length, 0); assert.equal(m.calls.length, 0);
});

test('invocation snapshots data and context before deferred native diagnostics resolve', async t => {
  const calls = network(t); const m = mock(); let resolve!: (value: string) => void;
  m.native.collect = value => {
    m.calls.push({ method: 'collect', value });
    return new Promise<string>(finish => { resolve = finish; });
  };
  const context = { user: { id: 'original' } }; const data = { nested: { text: 'original' } };
  const relay = createClient(m.native, { ...configuration, context });
  const sending = relay.send(data); await tick();
  assert.equal(m.calls[0].method, 'collect'); assert.equal(typeof resolve, 'function'); assert.equal(calls.length, 0);
  context.user.id = 'changed'; data.nested.text = 'changed'; relay.setContext({ replaced: true });
  resolve(JSON.stringify({ app: { id: 'app.example' }, device: { memoryTotalBytes: 1234 } }));
  await sending;
  const accepted = JSON.parse(calls[0].init.body as string);
  assert.deepEqual(accepted.context, { user: { id: 'original' } });
  assert.deepEqual(accepted.data, { nested: { text: 'original' } });
  assert.deepEqual(accepted.device, { memoryTotalBytes: 1234 }); assert.equal(calls.length, 1);
});

test('context replacement, per-send override and clearing are detached and do not merge', async t => {
  const calls = network(t); const relay = createClient(mock().native, configuration);
  const next = { user: { id: 'one' } }; relay.setContext(next); next.user.id = 'two';
  await relay.send(null, { context: { only: true } });
  await relay.send(null); relay.clearContext(); await relay.send(null);
  assert.deepEqual(calls.filter(call => call.init.method === 'POST').map(call => JSON.parse(call.init.body as string).context), [{ only: true }, { user: { id: 'one' } }, {}]);
  assert.throws(() => relay.setContext({ value: NaN }), TypeError);
});

test('invocation context remains fixed when reading options replaces stored context', async t => {
  const calls = network(t), relay = createClient(mock().native, { ...configuration, context: { before: true } });
  await relay.send({}, { get screenshot() { relay.setContext({ after: true }); return false; } });
  await relay.send({});
  assert.deepEqual(calls.map(call => JSON.parse(call.init.body as string).context), [{ before: true }, { after: true }]);
});

test('invalid per-send context releases replay without native collection or delivery', async t => {
  const calls = network(t), m = mock(), replay = replayMock();
  const relay = createClient(m.native, { ...configuration, replay: replay.provider });
  for (const context of [null, [], { invalid: NaN }]) {
    await assert.rejects(relay.send({}, { context } as never), code('invalid-data'));
    assert.equal(replay.cancelled.at(-1), replay.frozen.at(-1)!.submissionId);
  }
  assert.equal(replay.frozen.length, 3); assert.equal(replay.cancelled.length, 3);
  assert.equal(m.calls.length, 0); assert.equal(calls.length, 0);
});

test('cancellation or destruction during context inspection prevents native collection', async t => {
  const calls = network(t);
  for (const destroy of [false, true]) {
    const m = mock(), replay = replayMock(), controller = new AbortController();
    const relay = createClient(m.native, { ...configuration, replay: replay.provider });
    await assert.rejects(relay.send({}, {
      signal: controller.signal,
      get context() {
        if (destroy) relay.destroy(); else controller.abort();
        return { oldUser: true };
      },
    }), code('cancelled'));
    assert.equal(replay.frozen.length, 1);
    assert.ok(replay.cancelled.includes(replay.frozen[0].submissionId));
    assert.equal(m.calls.some(call => call.method === 'collect'), false);
  }
  assert.equal(calls.length, 0);
});

test('factory rejects malformed local upload limits without collection or network', async t => {
  const calls = network(t); const m = mock();
  for (const uploadLimits of [null, [], {}, { maxFiles: 1, maxFileBytes: 1 },
    { ...defaultLimits, maxFiles: -1 }, { ...defaultLimits, maxFileBytes: 1.5 },
    { ...defaultLimits, maxTotalFileBytes: Number.MAX_SAFE_INTEGER + 1 }, { ...defaultLimits, maxFiles: Infinity }]) {
    assert.throws(() => createClient(m.native, { ...configuration, uploadLimits } as never), TypeError);
  }
  assert.doesNotThrow(() => createClient(m.native, { ...configuration, uploadLimits: { maxFiles: 0, maxFileBytes: 0, maxTotalFileBytes: 0 } }));
  assert.equal(calls.length, 0); assert.equal(m.calls.length, 0);
});

test('screenshot capture respects local client and per-send restrictions independently', async t => {
  network(t);
  for (const [host, invocation] of [[false, true], [true, false], [true, true]]) {
    const m = mock(); const relay = createClient(m.native, { ...configuration, screenshot: host });
    await relay.send({}, { screenshot: invocation });
    assert.equal(m.calls.filter(call => call.method === 'capture').length, host && invocation ? 1 : 0);
  }
});

test('omitted local screenshot settings allow capture without a configuration request', async t => {
  const calls = network(t); const m = mock(); const defaults = { ...configuration }; delete defaults.screenshot;
  await createClient(m.native, defaults).send({});
  assert.equal(m.calls.filter(call => call.method === 'capture').length, 1);
  assert.equal(calls.length, 1);
});

test('diagnostic or capture failure still permits a data-only submission', async t => {
  const calls = network(t); const m = mock();
  m.native.collect = async () => { throw new Error('Unavailable'); };
  m.native.capture = async () => { throw new Error('Unavailable'); };
  await createClient(m.native, { ...configuration, screenshot: true }).send({ message: 'Useful' });
  const body = JSON.parse(calls[0].init.body as string);
  assert.deepEqual(body.device, {}); assert.deepEqual(body.app, { id: configuration.appId }); assert.equal(body.screenshot, undefined);
});

test('local collection runs once before a failed screenshot ticket and excludes native file locations and credentials', async t => {
  const m = mock(); let requests = 0; const summaries: string[] = [];
  m.native.capture = async () => JSON.stringify({ uri: 'file:///private/sdk/screenshot.png', mimeType: 'image/png', width: 200, height: 100, byteSize: 1000 });
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('Server unavailable'); });
  const relay = createClient(m.native, { ...configuration, screenshot: true, context: { screen: 'Checkout' } });
  await assert.rejects(relay.send({ message: 'Prepared locally' }, { onCollected(json, uri) {
    assert.equal(requests, 0); assert.equal(uri, 'file:///private/sdk/screenshot.png'); summaries.push(json);
  } }), code('delivery'));
  assert.equal(summaries.length, 1); assert.equal(requests, 1);
  const collected = JSON.parse(summaries[0]);
  assert.deepEqual(collected.submission.data, { message: 'Prepared locally' });
  assert.deepEqual(collected.submission.context, { screen: 'Checkout' });
  assert.deepEqual(collected.submission.device, { memoryTotalBytes: 1234 });
  assert.deepEqual(collected.submission.screenshot, { mimeType: 'image/png', width: 200, height: 100, byteSize: 1000 });
  assert.equal(collected.formData, undefined);
  assert.ok(!summaries[0].includes('file:///')); assert.ok(!summaries[0].includes(configuration.publishableKey));
  assert.equal(m.calls.at(-1)?.method, 'release');
});

test('local multipart collection preserves field order and inspected file metadata without URIs when capture fails', async t => {
  const form = nativeFormData(t); const calls = network(t); const m = mock(); const summaries: string[] = [];
  form.append('tag', 'one'); form.append('file', { uri: 'file:///cache/local.txt', name: 'local.txt', type: 'text/plain' });
  form.append('tag', 'two'); form.append('photo', { uri: 'content://granted/photo', name: '雪.png', type: 'image/png' });
  m.native.inspectFiles = async () => JSON.stringify({ attachments: [19, 70] });
  m.native.capture = async () => { throw new Error('Protected content'); };
  await createClient(m.native, { ...configuration, screenshot: true }).send(form, { onCollected(json, uri) {
    assert.equal(calls.length, 0); assert.equal(uri, undefined); summaries.push(json);
  } });
  assert.equal(summaries.length, 1);
  const collected = JSON.parse(summaries[0]);
  assert.deepEqual(collected.formData, [
    { name: 'tag', value: 'one' }, { name: 'file', file: { name: 'local.txt', mimeType: 'text/plain', byteSize: 19 } },
    { name: 'tag', value: 'two' }, { name: 'photo', file: { name: '雪.png', mimeType: 'image/png', byteSize: 70 } },
  ]);
  assert.equal(collected.submission.data, undefined); assert.equal(collected.submission.screenshot, undefined);
  assert.ok(!summaries[0].includes('file:///')); assert.ok(!summaries[0].includes('content://'));
  assert.deepEqual(collected.submission, JSON.parse((calls[0].init.body as unknown as URIFormData).parts.at(-1)![1] as string));
});

test('local collection failures and unresolved observer promises cannot alter or delay event acceptance', async t => {
  const calls = network(t); const m = mock();
  m.native.capture = async () => JSON.stringify({ uri: 'file:///private/screenshot.png', mimeType: 'image/png', width: 200, height: 100, byteSize: 1000 });
  const relay = createClient(m.native, { ...configuration, screenshot: true });
  for (const onCollected of [() => { throw new Error('Observer failed'); }, () => Promise.reject(new Error('Observer rejected')), () => new Promise<void>(() => {})]) {
    const receipt = await relay.send({ count: 1 }, { onCollected });
    assert.equal(receipt.id, 'event-1');
  }
  await tick(); assert.equal(calls.length, 3); assert.equal(m.calls.filter(call => call.method === 'release').length, 3);
  assert.ok(calls.every(call => call.url.endsWith('/uploads') && !String(call.init.body).includes('file:///')));
});

test('local collection can cancel or destroy its send before any request', async t => {
  const calls = network(t);
  for (const destroy of [false, true]) {
    const m = mock(); const relay = createClient(m.native, configuration); const controller = new AbortController(); let collected = 0;
    await assert.rejects(relay.send({}, { signal: controller.signal, onCollected() {
      collected++; if (destroy) relay.destroy(); else controller.abort();
    } }), code('cancelled'));
    assert.equal(collected, 1); assert.equal(m.calls.at(-1)?.method, 'release');
  }
  assert.equal(calls.length, 0);
});

test('local collection is read once and is not emitted for rejected data or oversized final metadata', async t => {
  const calls = network(t); const m = mock(); const relay = createClient(m.native, configuration); let reads = 0, collected = 0;
  await relay.send({}, { get onCollected() { reads++; return (_json: string, uri?: string) => { assert.equal(uri, undefined); collected++; }; } });
  assert.equal(reads, 1); assert.equal(collected, 1);
  await assert.rejects(relay.send({ text: 'x'.repeat(65 * 1024) }, { onCollected() { collected++; } }), code('invalid-data'));
  m.native.collect = async () => JSON.stringify({ app: { id: configuration.appId }, device: { text: 'x'.repeat(128 * 1024) } });
  await assert.rejects(relay.send({}, { onCollected() { collected++; } }), code('invalid-data'));
  assert.equal(collected, 1); assert.equal(calls.length, 1);
});

test('four active sends are bounded and cancellation releases each native operation', async t => {
  network(t); t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
  }));
  const m = mock(); const relay = createClient(m.native, configuration);
  const controller = new AbortController();
  const pending = Array.from({ length: 4 }, () => relay.send({}, { signal: controller.signal }));
  await assert.rejects(relay.send({}), code('busy'));
  await tick(); controller.abort();
  for (const result of pending) await assert.rejects(result, code('cancelled'));
  assert.equal(m.calls.filter(call => call.method === 'release').length, 4);
});

test('already aborted sends do no collection or network work', async t => {
  const calls = network(t); const m = mock(); const relay = createClient(m.native, configuration); const controller = new AbortController(); controller.abort();
  await assert.rejects(relay.send({}, { signal: controller.signal }), code('cancelled'));
  assert.equal(calls.length, 0); assert.equal(m.calls.length, 0);
});

test('late native diagnostics after cancellation never capture or submit', async t => {
  const calls = network(t); const m = mock(); let complete!: (value: string) => void;
  m.native.collect = value => {
    m.calls.push({ method: 'collect', value });
    return new Promise<string>(resolve => { complete = resolve; });
  };
  const relay = createClient(m.native, { ...configuration, screenshot: true }); const controller = new AbortController();
  const pending = relay.send({}, { signal: controller.signal }); await tick(); controller.abort();
  complete(JSON.stringify({ app: { id: 'app.example' }, device: {} }));
  await assert.rejects(pending, code('cancelled'));
  assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'capture').length, 0);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
});

test('failed delivery exposes its ID for explicit retry and never retries automatically', async t => {
  const calls = network(t); const standard = globalThis.fetch; let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (++attempts === 1) return new Response('', { status: 503 });
    return standard(url as RequestInfo, init);
  });
  const m = mock(); const relay = createClient(m.native, configuration); let submissionId = '';
  try { await relay.send({ value: true }); assert.fail(); }
  catch (error) { assert.ok(error instanceof RelaySendError); assert.equal(error.code, 'delivery'); submissionId = error.submissionId; }
  assert.equal(attempts, 1);
  const receipt = await relay.send({ value: true }, { submissionId });
  assert.equal(receipt.submissionId, submissionId); assert.equal(attempts, 2); assert.equal(calls.length, 1);
});

test('ignored operational failures are handled internally and still reject for a later caller', async t => {
  network(t); const standard = globalThis.fetch; let unavailable = true;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => unavailable ? new Response('', { status: 503 }) : standard(url as RequestInfo, init));
  let unhandled = 0; const observe = () => { unhandled++; };
  process.on('unhandledRejection', observe); t.after(() => { process.off('unhandledRejection', observe); });
  const relay = createClient(mock().native, configuration);
  const pending = relay.send({ message: 'Report without blocking the app' });
  await tick(); await tick();
  assert.equal(unhandled, 0); await assert.rejects(pending, code('delivery'));
  unavailable = false; assert.equal((await relay.send({ recovered: true })).id, 'event-1');
});
test('native ID failures stay contained before any resource allocation', async t => {
  const calls = network(t); let unhandled = 0; const observe = () => { unhandled++; };
  process.on('unhandledRejection', observe); t.after(() => { process.off('unhandledRejection', observe); });
  for (const failingCall of [1, 2]) {
    const m = mock(); const createId = m.native.createId; let count = 0; const failure = new Error('Native runtime unavailable');
    m.native.createId = () => { if (++count === failingCall) throw failure; return createId(); };
    const pending = createClient(m.native, configuration).send({}); await tick(); await tick();
    await assert.rejects(pending, failingCall === 1 ? error => error === failure : code('delivery'));
    assert.equal(m.calls.length, 0);
  }
  const m = mock(); m.native.createId = () => { throw new Error('Runtime unavailable'); };
  const submissionId = 'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF'; let reads = 0;
  const pending = createClient(m.native, configuration).send({}, { get submissionId() { reads++; return submissionId; } });
  await tick(); await assert.rejects(pending, error => error instanceof RelaySendError && error.code === 'delivery' && error.submissionId === submissionId);
  assert.equal(reads, 1); assert.equal(unhandled, 0); assert.equal(calls.length, 0);
});

test('destroy is idempotent, stops active work and leaves another client usable', async t => {
  network(t); const m = mock(); const a = createClient(m.native, configuration); const b = createClient(m.native, configuration);
  a.destroy(); a.destroy(); await assert.rejects(a.send({}), code('destroyed'));
  assert.throws(() => a.setContext({ user: 'gone' }), /destroyed/);
  await b.send({});
});
test('reentrant destruction during context copying cannot restore retired identity data', async t => {
  const calls = network(t); const relay = createClient(mock().native, configuration);
  const context = new Proxy({ userId: 'retired-user' }, { ownKeys(value) { relay.destroy(); return Reflect.ownKeys(value); } });
  assert.throws(() => relay.setContext(context), /destroyed/);
  await assert.rejects(relay.send({}), code('destroyed')); assert.equal(calls.length, 0);
});

test('invalid send options retain a usable generated submission ID', async t => {
  const calls = network(t); const relay = createClient(mock().native, configuration);
  for (const options of [{ submissionId: 'bad' }, { screenshot: 'yes' }, { signal: {} }, { onCollected: true }]) {
    await assert.rejects(relay.send({}, options as never), code('invalid-options'));
  }
  assert.equal(calls.length, 0);
});
test('partial legacy calls and payload-shaped options fail without collection or requests', async t => {
  const calls = network(t); const m = mock(); const relay = createClient(m.native, configuration);
  const legacy = relay.send as unknown as (...args: unknown[]) => Promise<unknown>;
  await assert.rejects(legacy('contact', { message: 'Old payload' }, { screenshot: false }), code('invalid-options'));
  for (const options of [{ message: 'Old payload' }, { screenshot: false, extra: true }, { [Symbol('unknown')]: true }, [], new Date(), Object.create({ screenshot: false })]) {
    await assert.rejects(relay.send('contact', options as never), code('invalid-options'));
  }
  assert.equal(calls.length, 0); assert.equal(m.calls.length, 0);
  await relay.send('Literal string data', { screenshot: false });
  assert.equal(JSON.parse(calls[0].init.body as string).data, 'Literal string data');
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_example' });
});

test('capture waiting stops at five seconds, cancels native work and ignores a late PNG', async t => {
  const calls = network(t); const m = mock();
  let finish!: (value: string) => void;
  m.native.capture = value => { m.calls.push({ method: 'capture', value }); return new Promise<string>(resolve => { finish = resolve; }); };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = createClient(m.native, { ...configuration, screenshot: true }).send({});
  await tick(); assert.equal(typeof finish, 'function');
  t.mock.timers.tick(5000); await tick();
  await pending;
  assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
  assert.equal(JSON.parse(calls.at(-1)!.init.body as string).screenshot, undefined);
  finish(JSON.stringify({ uri: 'file:///late.png', mimeType: 'image/png', width: 1, height: 1, byteSize: 70 }));
  await tick(); assert.equal(calls.length, 1); assert.equal(m.calls.at(-1)?.method, 'release');
});

test('destroying active sends aborts fetch and does not acknowledge a late success', async t => {
  let complete!: (value: Response) => void; let submissionId = '';
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    submissionId = JSON.parse(init.body as string).submissionId;
    return new Promise<Response>(resolve => { complete = resolve; });
  });
  const m = mock(); const relay = createClient(m.native, configuration);
  const pending = relay.send({}); await tick(); relay.destroy();
  complete(Response.json({ receipt: { id: 'accepted-too-late', submissionId, receivedAt: '2026-11-30T00:00:00Z' } }));
  await assert.rejects(pending, code('cancelled'));
  assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
  assert.equal(m.calls.at(-1)?.method, 'release');
});

test('cancellation failures cannot escape destroy or skip native cleanup', async t => {
  network(t); t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true });
  }));
  const OriginalController = globalThis.AbortController;
  globalThis.AbortController = class extends OriginalController {
    override abort(reason?: unknown) { super.abort(reason); throw new Error('Device cancellation failed'); }
  };
  t.after(() => { globalThis.AbortController = OriginalController; });
  const m = mock(); const relay = createClient(m.native, configuration); const pending = relay.send({}); await tick();
  assert.doesNotThrow(() => relay.destroy()); await assert.rejects(pending, code('cancelled'));
  assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
});


test('relay URL dot segments reject before collection or network', async t => {
  const calls = network(t); const m = mock();
  for (const relayId of ['.', '..', ' .. ']) assert.throws(() => createClient(m.native, { ...configuration, relayId }), TypeError);
  assert.equal(calls.length, 0); assert.equal(m.calls.length, 0);
});

test('native teardown errors cannot replace durable acceptance or escape cancellation', async t => {
  network(t); const m = mock();
  m.native.release = () => { throw new Error('Runtime gone'); };
  const relay = createClient(m.native, configuration);
  assert.equal((await relay.send({})).id, 'event-1');
  let finish!: () => void;
  m.native.collect = async () => { await new Promise<void>(resolve => { finish = resolve; }); return JSON.stringify({ app: { id: 'app.example' }, device: {} }); };
  const controller = new AbortController();
  const pending = relay.send({}, { signal: controller.signal }); controller.abort();
  const rejected = assert.rejects(pending, code('cancelled')); finish(); await rejected;
  relay.destroy();
});

test('timestamp and context precede custom diagnostic reflection', async t => {
  const now = Date.parse('2026-11-30T00:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const calls = network(t); const relay = createClient(mock().native, { ...configuration, context: { before: true } });
  const input = new Proxy({}, { ownKeys() { t.mock.timers.tick(1000); relay.setContext({ after: true }); return []; } });
  await relay.send(input);
  const body = JSON.parse(calls[0].init.body as string);
  assert.equal(body.invokedAt, new Date(now).toISOString()); assert.deepEqual(body.context, { before: true });
});

test('one send API preserves JSON sensitive keys and automatically redacts diagnostic values', async t => {
  const calls = network(t); const relay = createClient(mock().native, configuration);
  assert.deepEqual(Object.keys(relay).sort(), ['clearContext', 'destroy', 'send', 'setContext']);
  const input = { password: 'explicit form value', token: 'explicit token', count: 0 };
  await relay.send(input);
  await relay.send(Object.assign(new Error('Diagnostic'), input));
  const raw = JSON.parse(calls[0].init.body as string); const diagnostic = JSON.parse(calls[1].init.body as string);
  assert.equal(raw.kind, 'data'); assert.deepEqual(raw.data, input);
  assert.equal(diagnostic.kind, 'diagnostic'); assert.deepEqual(diagnostic.data.value.password, { $type: 'redacted' });
  assert.deepEqual(diagnostic.data.value.token, { $type: 'redacted' }); assert.equal(diagnostic.data.value.count, 0);
});

test('native FormData validates URI sizes and preserves repeated fields/files in final multipart', async t => {
  const form = nativeFormData(t); const calls = network(t); const m = mock();
  form.append('tag', 'one'); form.append('tag', 'two'); form.append('file', { uri: 'file:///cache/local.txt', name: 'local.txt', type: 'text/plain' });
  form.append('photo', { uri: 'content://host.granted/photo', name: '雪.png', type: 'image/png' });
  await createClient(m.native, configuration).send(form);
  assert.equal(m.calls[0].method, 'collect'); assert.equal(m.calls[1].method, 'inspectFiles');
  assert.deepEqual(JSON.parse(m.calls[1].value).attachmentURIs, ['file:///cache/local.txt', 'content://host.granted/photo']);
  assert.deepEqual(JSON.parse(m.calls[1].value).uploadLimits, defaultLimits);
  const body = calls[0].init.body as unknown as URIFormData;
  assert.deepEqual(body.parts.slice(0, 4), form.parts.map(([name, value]) => [name, typeof value === 'string' ? value : {
    ...(value as object), name: encodeURIComponent((value as { name: string }).name), byteSize: 12,
  }]));
  const metadata = JSON.parse(body.parts.at(-1)![1] as string);
  assert.equal(body.parts.at(-1)![0], '_relay_metadata'); assert.equal(metadata.kind, 'data'); assert.equal(Object.hasOwn(metadata, 'data'), false);
  assert.equal(Object.hasOwn(metadata, 'attachments'), false); assert.equal(Object.hasOwn(metadata.device, 'attachments'), false);
  assert.deepEqual(calls[0].init.headers, { 'X-Relay-Key': 'pk_example' });
  assert.equal(m.calls.at(-1)?.method, 'release');
});

test('explicit native file validation failures never degrade into diagnostic or data-only delivery', async t => {
  const form = nativeFormData(t); const calls = network(t); form.append('file', { uri: 'file:///missing.txt' });
  for (const attachments of [undefined, [], [-1], [3 * 1024 * 1024 + 1], ['12'], [null]]) {
    const m = mock(); m.native.inspectFiles = async () => JSON.stringify({ attachments });
    await assert.rejects(createClient(m.native, configuration).send(form), code('invalid-data'));
    assert.equal(m.calls.at(-1)?.method, 'release');
  }
  const m = mock(); m.native.inspectFiles = async () => { throw new Error('No URI grant'); };
  await assert.rejects(createClient(m.native, configuration).send(form), code('invalid-data'));
  assert.equal(calls.length, 0); assert.equal(m.calls.at(-1)?.method, 'release');
});

test('stalled URI metadata validation releases native work at five seconds and ignores late results', async t => {
  const form = nativeFormData(t); const calls = network(t); const m = mock(); form.append('file', { uri: 'content://provider/stalled' });
  let complete!: (value: string) => void;
  m.native.inspectFiles = async () => new Promise<string>(resolve => { complete = resolve; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = createClient(m.native, configuration).send(form);
  const rejection = assert.rejects(pending, code('invalid-data')); await tick(); t.mock.timers.tick(5000); await rejection;
  assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
  complete(JSON.stringify({ attachments: [1] })); await tick(); assert.equal(calls.length, 0);
});
test('bounded native worker contention exposes a retryable busy result and releases its slot', async t => {
  const form = nativeFormData(t); const calls = network(t); const m = mock(); form.append('file', { uri: 'file:///cache/local.txt' });
  m.native.inspectFiles = async () => { throw Object.assign(new Error('Worker is occupied'), { code: 'E_BUSY' }); };
  await assert.rejects(createClient(m.native, configuration).send(form), code('busy'));
  assert.equal(calls.length, 0); assert.equal(m.calls.at(-1)?.method, 'release');
});

test('local file limits permit overrides and reject excess before capture or upload', async t => {
  const form = nativeFormData(t); form.append('file', { uri: 'file:///cache/large.bin' });
  const larger = 4 * 1024 * 1024; const calls = network(t);
  const limits = { maxFiles: 1, maxFileBytes: larger, maxTotalFileBytes: larger };
  const m = mock(); m.native.inspectFiles = async value => {
    m.calls.push({ method: 'inspectFiles', value }); return JSON.stringify({ attachments: [larger] });
  };
  const relay = createClient(m.native, { ...configuration, uploadLimits: limits });
  limits.maxFileBytes = 0;
  await relay.send(form); assert.equal(calls.length, 1);
  assert.equal(JSON.parse(m.calls.find(call => call.method === 'inspectFiles')!.value).uploadLimits.maxFileBytes, larger);
  for (const uploadLimits of [{ maxFiles: 0, maxFileBytes: 0, maxTotalFileBytes: 0 }, { maxFiles: 1, maxFileBytes: 10, maxTotalFileBytes: 20 }]) {
    const next = mock(); const before: number = calls.length;
    await assert.rejects(createClient(next.native, { ...configuration, screenshot: true, uploadLimits }).send(form), code('invalid-data'));
    assert.equal(calls.length, before); assert.equal(next.calls.filter(call => call.method === 'capture').length, 0);
  }
  const fallback = mock(); await createClient(fallback.native, configuration).send(form); assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(fallback.calls.find(call => call.method === 'inspectFiles')!.value).uploadLimits, defaultLimits);
  const oversize = mock(); oversize.native.inspectFiles = async () => JSON.stringify({ attachments: [larger] });
  await assert.rejects(createClient(oversize.native, configuration).send(form), code('invalid-data')); assert.equal(calls.length, 2);
});

test('defaults limit file count while explicit local limits may exceed ten', async t => {
  const form = nativeFormData(t); for (let index = 0; index < 11; index++) form.append('file', { uri: `file:///cache/${index}.txt` });
  const calls = network(t); const m = mock();
  await assert.rejects(createClient(m.native, configuration).send(form), code('invalid-data'));
  assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'inspectFiles').length, 0);
  await createClient(mock().native, { ...configuration, uploadLimits: { maxFiles: 11, maxFileBytes: 100, maxTotalFileBytes: 1000 } }).send(form);
  assert.equal(calls.length, 1);
});

test('any zero local file limit disables even an empty native file before inspection', async t => {
  const form = nativeFormData(t); form.append('file', { uri: 'file:///cache/empty.txt' });
  const calls = network(t);
  for (const name of ['maxFiles', 'maxFileBytes', 'maxTotalFileBytes'] as const) {
    const m = mock(); m.native.inspectFiles = async () => JSON.stringify({ attachments: [0] });
    await assert.rejects(createClient(m.native, { ...configuration, uploadLimits: { ...defaultLimits, [name]: 0 } }).send(form), code('invalid-data'));
    assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'inspectFiles').length, 0);
  }
});

test('text-only native FormData can still submit when optional native diagnostics fail', async t => {
  const form = nativeFormData(t); const calls = network(t); const m = mock(); form.append('message', 'Useful');
  m.native.collect = async () => { throw new Error('No diagnostics'); };
  await createClient(m.native, configuration).send(form);
  const body = calls[0].init.body as unknown as URIFormData; assert.deepEqual(body.parts[0], ['message', 'Useful']);
  assert.deepEqual(JSON.parse(body.parts.at(-1)![1] as string).device, {});
});

test('throwing signal registration removes a partially attached listener and releases slots', async t => {
  const calls = network(t); const m = mock(); const relay = createClient(m.native, configuration);
  let listener: unknown; let removals = 0;
  const signal = {
    aborted: false,
    addEventListener(_name: string, value: unknown) { listener = value; throw new Error('Broken signal'); },
    removeEventListener(_name: string, value: unknown) { assert.equal(value, listener); listener = undefined; removals++; },
  } as unknown as AbortSignal;
  for (let index = 0; index < 5; index++) await assert.rejects(relay.send({}, { signal }), code('invalid-options'));
  assert.equal(listener, undefined); assert.equal(removals, 5); assert.equal(calls.length, 0); assert.equal(m.calls.length, 0);
  await relay.send({}); assert.equal(m.calls.at(-1)?.method, 'release');
});

test('a signal getter that throws during registration cannot leak an active slot', async t => {
  network(t); const relay = createClient(mock().native, configuration); let reads = 0;
  const signal = {
    aborted: false,
    get addEventListener() { if (++reads > 1) throw new Error('Broken signal'); return () => {}; },
    removeEventListener() {},
  } as unknown as AbortSignal;
  await assert.rejects(relay.send({}, { signal }), code('invalid-options'));
  for (let index = 0; index < 4; index++) await relay.send({});
});

test('throwing signal cleanup preserves acceptance and always releases native files and slots', async t => {
  network(t); const m = mock(); const relay = createClient(m.native, configuration);
  for (const getter of [false, true]) {
    let reads = 0;
    const signal = {
      aborted: false, addEventListener() {},
      get removeEventListener() {
        if (getter && ++reads > 1) throw new Error('Broken getter');
        return () => { throw new Error('Broken signal cleanup'); };
      },
    } as unknown as AbortSignal;
    const before = m.calls.filter(call => call.method === 'release').length;
    const receipt = await relay.send({}, { signal }); assert.equal(receipt.id, 'event-1');
    assert.equal(m.calls.filter(call => call.method === 'release').length, before + 1);
  }
  await relay.send({});
});

test('throwing signal cleanup cannot replace a delivery failure or skip native release', async t => {
  network(t); t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  const m = mock(); const relay = createClient(m.native, configuration);
  const signal = { aborted: false, addEventListener() {}, removeEventListener() { throw new Error('Secret cleanup failure'); } } as unknown as AbortSignal;
  await assert.rejects(relay.send({}, { signal }), code('delivery'));
  assert.equal(m.calls.at(-1)?.method, 'release');
});

test('a caller-supplied uppercase retry ID is preserved exactly', async t => {
  const calls = network(t); const relay = createClient(mock().native, configuration);
  const submissionId = 'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF';
  const receipt = await relay.send({ retry: true }, { submissionId });
  assert.equal(receipt.submissionId, submissionId);
  assert.equal(JSON.parse(calls[0].init.body as string).submissionId, submissionId);
});

test('combined local file sizes reject before capture and text-only forms still allow zero file limits', async t => {
  const form = nativeFormData(t); const calls = network(t); const m = mock();
  form.append('file', { uri: 'file:///cache/one.txt' }); form.append('file', { uri: 'file:///cache/two.txt' });
  await assert.rejects(createClient(m.native, { ...configuration, screenshot: true,
    uploadLimits: { maxFiles: 2, maxFileBytes: 20, maxTotalFileBytes: 20 } }).send(form), code('invalid-data'));
  assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'inspectFiles').length, 1);
  assert.equal(m.calls.filter(call => call.method === 'capture').length, 0);
  const text = new URIFormData(); text.append('message', 'No files');
  const next = mock();
  await createClient(next.native, { ...configuration, uploadLimits: { maxFiles: 0, maxFileBytes: 0, maxTotalFileBytes: 0 } }).send(text);
  assert.equal(calls.length, 1); assert.equal(next.calls.filter(call => call.method === 'inspectFiles').length, 0);
});

test('replay freezes before diagnostics and returns the event receipt without waiting for media or taking a PNG', async t => {
  const calls = network(t); const m = mock();
  let finishMedia!: () => void;
  const replay = replayMock(() => new Promise<void>(resolve => { finishMedia = resolve; }));
  const collect = m.native.collect; let frozenAtCollection: string | undefined;
  m.native.collect = value => { frozenAtCollection = replay.frozen[0]?.submissionId; return collect(value); };
  const relay = createClient(m.native, { ...configuration, screenshot: true, replay: replay.provider });
  const receipt = await relay.send({ message: 'Accepted before optional media' });
  assert.equal(calls.length, 1); assert.equal(frozenAtCollection, receipt.submissionId);
  assert.deepEqual(replay.frozen, [{ submissionId: receipt.submissionId, isRetry: false, allowed: true }]);
  assert.deepEqual(replay.accepted, [receipt]); assert.equal(typeof finishMedia, 'function');
  assert.equal(m.calls.filter(call => call.method === 'capture').length, 0);
  assert.equal(m.calls.at(-1)?.method, 'release');
  const body = JSON.parse(calls[0].init.body as string);
  assert.equal(body.screenshot, undefined); assert.equal(body.replay, undefined);
  assert.deepEqual(replay.scopes, [{ baseUrl: 'https://api.feedbackrelay.app', teamId: 'team', relayId: 'contact',
    appId: 'app.example', publishableKey: 'pk_example', enabled: true }]);
  finishMedia();
});

test('replay freezes before caller inspection and rejected data releases its history', async t => {
  const calls = network(t); const replay = replayMock(); const m = mock();
  const relay = createClient(m.native, { ...configuration, replay: replay.provider });
  const input = new Proxy({}, { ownKeys() { assert.equal(replay.frozen.length, 1); return []; } });
  const context = new Proxy({ user: 'before' }, { ownKeys(value) { assert.equal(replay.frozen.length, 1); return Reflect.ownKeys(value); } });
  await relay.send(input, { get context() { assert.equal(replay.frozen.length, 1); return context; } });
  await assert.rejects(relay.send({ text: 'x'.repeat(65 * 1024) }), code('invalid-data'));
  assert.equal(calls.length, 1);
  assert.deepEqual(replay.cancelled, [replay.frozen.at(-1)!.submissionId]);
});

test('ordinary delivery failure retains the replay lease for an explicit same-ID retry', async t => {
  network(t); const standard = globalThis.fetch; let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (++attempts === 1) return new Response('', { status: 503 });
    return standard(url as RequestInfo, init);
  });
  const replay = replayMock(); const m = mock();
  const relay = createClient(m.native, { ...configuration, screenshot: true, replay: replay.provider });
  let submissionId = '';
  await assert.rejects(relay.send({ failed: true }), error => {
    assert.ok(error instanceof RelaySendError); assert.equal(error.code, 'delivery'); submissionId = error.submissionId; return true;
  });
  assert.equal(attempts, 1); assert.equal(replay.leases.size, 1);
  assert.equal(replay.cancelled.length, 0); assert.equal(replay.accepted.length, 0);
  const receipt = await relay.send({ failed: true }, { submissionId });
  assert.deepEqual(replay.frozen, [{ submissionId, isRetry: false, allowed: true }, { submissionId, isRetry: true, allowed: true }]);
  assert.equal(replay.leases.size, 1); assert.deepEqual(replay.accepted, [receipt]);
  assert.equal(replay.cancelled.length, 0); assert.equal(m.calls.filter(call => call.method === 'capture').length, 0);
});

test('replay uses local capture ceilings without clearing history for context changes', async t => {
  network(t);
  for (const [host, invocation] of [[false, true], [true, false], [true, true]]) {
    const replay = replayMock(); const m = mock();
    const relay = createClient(m.native, { ...configuration, screenshot: host, replay: replay.provider });
    relay.setContext({ user: 'one' }); relay.clearContext();
    await relay.send({}, { screenshot: invocation });
    assert.equal(replay.scopes[0].enabled, host); assert.equal(replay.frozen[0].allowed, host && invocation);
    assert.equal(replay.cleared, 0); assert.equal(m.calls.filter(call => call.method === 'capture').length, 0);
  }
});

test('optional replay hook failures cannot replace event acceptance or cause PNG fallback', async t => {
  network(t);
  for (const phase of ['attach', 'attach-type', 'freeze', 'accepted']) {
    const m = mock(); const provider: RelayReplayProvider = {
      attach() {
        if (phase === 'attach') throw new Error('Recorder temporarily unavailable');
        if (phase === 'attach-type') throw new TypeError('Recorder belongs to another scope');
        return {
          freeze() {
            if (phase === 'freeze') throw new Error('No history');
            return { accepted() { throw new Error('Media worker unavailable'); }, cancel() {} };
          },
          detach() { throw new Error('Recorder already released'); },
        };
      }, clear() {}, destroy() {},
    };
    const relay = createClient(m.native, { ...configuration, screenshot: true, replay: provider });
    assert.equal((await relay.send({ phase })).id, 'event-1');
    assert.equal(m.calls.filter(call => call.method === 'capture').length, 0);
    assert.doesNotThrow(() => relay.destroy());
  }
});

test('aborting replay work cancels its lease and never acknowledges a late event', async t => {
  network(t); let complete!: (value: Response) => void; let submissionId = '';
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    submissionId = JSON.parse(init.body as string).submissionId;
    return new Promise<Response>(resolve => { complete = resolve; });
  });
  const replay = replayMock(); const m = mock(); const controller = new AbortController();
  const relay = createClient(m.native, { ...configuration, replay: replay.provider });
  const pending = relay.send({}, { signal: controller.signal }); await tick(); controller.abort();
  complete(Response.json({ receipt: { id: 'accepted-too-late', submissionId, receivedAt: '2026-11-30T00:00:00Z' } }));
  await assert.rejects(pending, code('cancelled'));
  assert.ok(replay.cancelled.includes(submissionId)); assert.equal(replay.accepted.length, 0);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
});

test('destroy cancels its replay work, detaches once and leaves a shared recorder usable', async t => {
  network(t); const standard = globalThis.fetch; let complete!: (value: Response) => void; let submissionId = '';
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (String(url).endsWith('/contact')) {
      submissionId = JSON.parse(init.body as string).submissionId;
      return new Promise<Response>(resolve => { complete = resolve; });
    }
    return standard(url as RequestInfo, init);
  });
  const replay = replayMock(); const m = mock();
  const first = createClient(m.native, { ...configuration, screenshot: true, replay: replay.provider });
  const second = createClient(m.native, { ...configuration, relayId: 'another', replay: replay.provider });
  const pending = first.send({}); await tick();
  first.destroy(); first.destroy();
  complete(Response.json({ receipt: { id: 'accepted-too-late', submissionId, receivedAt: '2026-11-30T00:00:00Z' } }));
  await assert.rejects(pending, code('cancelled')); assert.ok(replay.cancelled.includes(submissionId));
  assert.equal(replay.detached, 1); assert.equal(replay.destroyed, 0); assert.equal(replay.cleared, 0);
  await assert.rejects(first.send({}), code('destroyed'));
  const receipt = await second.send({ active: true }); assert.deepEqual(replay.accepted, [receipt]);
  second.destroy(); assert.equal(replay.detached, 2); assert.equal(replay.destroyed, 0);
});
