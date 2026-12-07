import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { registerHooks } from 'node:module';
import { createRecorder, type NativeBridge } from '../src/client';
import { sendReplay, type ReplayVideo } from '../src/delivery';
const transport = Symbol.for('relay.replay.test.transport');
const platform = Symbol.for('relay.replay.test.platform');
const multipartBridge = Symbol.for('relay.replay.test.multipartBridge');
const multipartHelperURL = new URL('../../react-native/src/android-multipart.ts', import.meta.url).href;
interface MultipartOptions {
  requestId: string; url: string; headers: Record<string, string>; timeoutMs: number;
  parts: [string, string | { uri: string; name: string; type: string; byteSize: number }][];
}
const runtime = globalThis as typeof globalThis & { [transport]?: typeof fetch; [platform]?: string;
  [multipartBridge]?: { createId(): string; uploadMultipart(value: string): Promise<string>; cancelMultipart(requestId: string): void } };
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@feedbackrelay/react-native/internal/android-multipart') return { url: multipartHelperURL, shortCircuit: true };
    if (specifier === './NativeRelaySDK' && context.parentURL === multipartHelperURL) return { url: 'relay-replay:test-multipart-bridge', shortCircuit: true };
    if (specifier === 'react-native') return { url: 'relay-replay:test-platform', shortCircuit: true };
    return specifier === 'react-native/Libraries/Network/fetch' ? { url: 'relay-replay:test-transport', shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'relay-replay:test-multipart-bridge') return { format: 'commonjs', shortCircuit: true, source: 'exports.default={createId:()=>globalThis[Symbol.for("relay.replay.test.multipartBridge")].createId(),uploadMultipart:value=>globalThis[Symbol.for("relay.replay.test.multipartBridge")].uploadMultipart(value),cancelMultipart:id=>globalThis[Symbol.for("relay.replay.test.multipartBridge")].cancelMultipart(id)}' };
    if (url === 'relay-replay:test-platform') return { format: 'commonjs', shortCircuit: true, source: 'exports.Platform={get OS(){return globalThis[Symbol.for("relay.replay.test.platform")]??"android"}}' };
    return url === 'relay-replay:test-transport' ? { format: 'commonjs', shortCircuit: true, source: 'exports.fetch=(...args)=>globalThis[Symbol.for("relay.replay.test.transport")](...args)' } : next(url, context);
  },
});
class URIFormData { parts: [string, unknown][] = []; append(name: string, value: unknown) { this.parts.push([name, value]); } }
const scope = { baseUrl: 'https://api.example.test', teamId: 'team', relayId: 'contact', appId: 'app', publishableKey: 'pk_test', enabled: true };
const video: ReplayVideo = { uri: 'file:///private/clip.mp4', byteSize: 100, width: 720, height: 400, durationMs: 1000, startedBeforeEventMs: 1100, endedBeforeEventMs: 100 };
const ticket = { id: 'media', status: 'pending', upload: { url: 'https://storage.example.test/', fields: { key: 'clip', policy: 'signed' } } };
const receipt = (submissionId: string) => ({ id: 'event', submissionId, receivedAt: '2026-11-30T00:00:00Z' });
async function flush() { for (let index = 0; index < 4; index++) await new Promise(resolve => setImmediate(resolve)); }
function native() {
  const calls: { method: string; value: string }[] = []; let index = 0;
  // Native lifecycle methods revoke leases even while JavaScript awaits an upload.
  const leases = new Map<string, string>();
  const bridge: NativeBridge = {
    create(value) { calls.push({ method: 'create', value }); return 'recorder'; },
    attach(value) { calls.push({ method: 'attach', value }); return `owner-${++index}`; },
    freeze(value) { calls.push({ method: 'freeze', value }); const id = `lease-${++index}`; leases.set(id, JSON.parse(value).attachmentId); return id; },
    preview(value) { calls.push({ method: 'preview', value }); const id = `preview-${++index}`; leases.set(id, JSON.parse(value).attachmentId); return id; },
    getCurrentFPS(value) { calls.push({ method: 'getCurrentFPS', value }); return 0; },
    async materialize(value) { calls.push({ method: 'materialize', value }); assert.ok(leases.has(value), 'A revoked lease cannot be materialized.'); return JSON.stringify(video); },
    release(value) { calls.push({ method: 'release', value }); leases.delete(value); return true; },
    detach(value) { calls.push({ method: 'detach', value }); for (const [id, owner] of leases) if (owner === value) leases.delete(id); return true; },
    clear(value) { calls.push({ method: 'clear', value }); leases.clear(); return true; },
    destroy(value) { calls.push({ method: 'destroy', value }); leases.clear(); return true; },
  };
  return { bridge, calls, leases };
}
function network(t: TestContext, responses: (unknown | (() => Promise<Response>))[]) {
  const calls: { url: string; init: RequestInit; native?: MultipartOptions }[] = [];
  const cancelled: string[] = [];
  const original = globalThis.FormData; globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; delete runtime[transport]; delete runtime[multipartBridge]; });
  const response = async () => {
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return typeof result === 'function' ? result() : Response.json(result ?? {});
  };
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init }); return response();
  });
  let requestIndex = 0;
  runtime[multipartBridge] = {
    createId: () => `00000000-0000-4000-8000-${String(++requestIndex).padStart(12, '0')}`,
    async uploadMultipart(value) {
      const options = JSON.parse(value) as MultipartOptions;
      const body = new URIFormData();
      for (const [name, part] of options.parts) body.append(name, part);
      calls.push({ url: options.url, init: { method: 'POST', headers: options.headers, body: body as unknown as FormData }, native: options });
      const result = await response();
      return JSON.stringify({ status: result.status, body: await result.text(), protocol: 'h2' });
    },
    cancelMultipart(requestId) { cancelled.push(requestId); },
  };
  runtime[transport] = globalThis.fetch; return Object.assign(calls, { cancelled });
}
test('automatic FPS fallback and fixed FPS use no configuration request', t => {
  const calls = network(t, []);
  for (const fps of [undefined, 'auto', 0, 11, NaN, 1.2]) {
    const m = native(); const recorder = createRecorder(m.bridge, { fps } as never);
    assert.deepEqual(JSON.parse(m.calls[0].value), {}); recorder.destroy();
  }
  const m = native(); const recorder = createRecorder(m.bridge, { fps: 3 });
  assert.deepEqual(JSON.parse(m.calls[0].value), { fps: 3 }); assert.equal(calls.length, 0); recorder.destroy();
  assert.throws(() => createRecorder(null), /native module/);
});
test('current FPS reads changing local choices, omits invalid values and never queries after destroy', t => {
  const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy()); let value = 0, queries = 0;
  m.bridge.getCurrentFPS = id => { assert.equal(id, 'recorder'); queries++; return value; };
  for (const next of [0, 1, 5, 10, 1.5, -1, 11, NaN, Infinity]) {
    value = next; assert.equal(recorder.currentFPS, Number.isInteger(next) && next >= 1 && next <= 10 ? next : undefined);
  }
  m.bridge.getCurrentFPS = () => { queries++; throw new Error('Native unavailable'); };
  assert.equal(recorder.currentFPS, undefined); const before = queries;
  recorder.destroy(); assert.equal(recorder.currentFPS, undefined); assert.equal(queries, before);
});
test('freeze is synchronous and export/upload begin only after the event receipt', async t => {
  const calls = network(t, [ticket, {}, { id: 'media', status: 'ready' }]); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  const attachment = recorder.attach(scope); const lease = attachment.freeze('one', false, true);
  await flush(); assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'materialize').length, 0);
  lease.accepted(receipt('one')); await flush();
  assert.deepEqual(calls.map(call => call.url), [`${scope.baseUrl}/v1/sdk/teams/team/relays/contact/replays`, ticket.upload.url, `${scope.baseUrl}/v1/sdk/teams/team/relays/contact/replays/media/complete`]);
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { protocolVersion: 1, submissionId: 'one', video: { mimeType: 'video/mp4', byteSize: 100, width: 720, height: 400, durationMs: 1000, startedBeforeEventMs: 1100, endedBeforeEventMs: 100 } });
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
  assert.deepEqual(calls[1].init.headers, {});
  assert.deepEqual((calls[1].init.body as unknown as URIFormData).parts.at(-1), ['file', { uri: video.uri, type: 'video/mp4', name: 'one.mp4', byteSize: video.byteSize }]);
  assert.ok(calls[1].native); assert.ok(calls[1].native.timeoutMs <= 30_000);
  assert.equal(calls[2].init.body, '{}'); assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
});
test('failed sidechannel work keeps the original artifact for explicit retry without automatic retries', async t => {
  const calls = network(t, [ticket, new Error('Storage unavailable'), ticket, {}, { id: 'media', status: 'ready' }]); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  const owner = recorder.attach(scope); const lease = owner.freeze('same', false, true); lease.accepted(receipt('same')); await flush();
  assert.equal(calls.length, 2); assert.equal(m.calls.filter(call => call.method === 'release').length, 0);
  await flush(); assert.equal(calls.length, 2); assert.equal(owner.freeze('same', true, true), lease);
  lease.accepted(receipt('same')); await flush();
  assert.equal(calls.length, 5); assert.equal(m.calls.filter(call => call.method === 'materialize').length, 1); assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
});
test('iOS uploads keep the existing native transport without an Expect header', async t => {
  runtime[platform] = 'ios'; t.after(() => { delete runtime[platform]; });
  const calls = network(t, [ticket, {}, { id: 'media', status: 'ready' }]);
  await sendReplay(scope, 'ios', video, new AbortController().signal);
  assert.equal(calls.length, 3); assert.equal(calls[1].init.headers, undefined);
  assert.equal(calls[1].native, undefined);
  assert.deepEqual(calls[0].init.headers, { 'Content-Type': 'application/json', 'X-Relay-Key': 'pk_test' });
});
test('cancelled uploads defer normal lease release and replacement work until the request settles', async t => {
  let finish!: (value: Response) => void;
  const calls = network(t, [ticket, () => new Promise(resolve => { finish = resolve; }), { id: 'second', status: 'ready' }]);
  const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy()); const owner = recorder.attach(scope);
  const first = owner.freeze('first', false, true); first.accepted(receipt('first')); await flush(); assert.equal(typeof finish, 'function');
  first.cancel(); const second = owner.freeze('second', false, true); second.accepted(receipt('second')); await flush();
  assert.deepEqual(calls.cancelled, [calls[1].native!.requestId]);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 0); assert.equal(m.calls.filter(call => call.method === 'materialize').length, 1);
  finish(Response.json({})); await flush();
  assert.equal(m.calls.filter(call => call.method === 'materialize').length, 2); assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
  assert.equal(calls.some(call => call.url.includes('/complete')), false);
});
test('Android replay multipart keeps ticket text unchanged and encodes its filename once', async t => {
  const fields = { key: 'clip/%name', policy: 'a+b=/%', 'Content-Type': 'video/mp4' };
  const calls = network(t, [{ ...ticket, upload: { ...ticket.upload, fields } }, {}, { id: 'media', status: 'ready' }]);
  await sendReplay(scope, 'clip/50% ü', video, new AbortController().signal);
  assert.deepEqual(calls[1].native!.parts, [
    ...Object.entries(fields),
    ['file', { uri: video.uri, type: 'video/mp4', name: 'clip_50%25%20%C3%BC.mp4', byteSize: 100 }],
  ]);
  assert.deepEqual(calls[1].native!.headers, {});
});
test('Android native upload failure cannot complete or alter the accepted event receipt', async t => {
  const calls = network(t, [ticket, new Error('Native HTTP request failed')]);
  const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  const eventReceipt = Object.freeze(receipt('accepted'));
  const lease = recorder.attach(scope).freeze('accepted', false, true);
  assert.equal(lease.accepted(eventReceipt), undefined);
  await flush();
  assert.deepEqual(eventReceipt, receipt('accepted'));
  assert.equal(calls.length, 2); assert.ok(calls[1].native);
  assert.equal(calls.some(call => call.url.endsWith('/complete')), false);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 0);
});
test('Android upload receives only the remaining replay job budget', async t => {
  t.mock.method(Date, 'now', () => 10_000);
  const calls = network(t, [ticket, {}, { id: 'media', status: 'ready' }]);
  await sendReplay(scope, 'deadline', video, new AbortController().signal, 10_750);
  assert.equal(calls[1].native!.timeoutMs, 750);
});
test('timed out Android upload defers normal lease release and replacement work until native settlement', async t => {
  let finish!: (value: Response) => void;
  const calls = network(t, [ticket, () => new Promise(resolve => { finish = resolve; }), { id: 'second', status: 'ready' }]);
  const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const owner = recorder.attach(scope);
  owner.freeze('first', false, true).accepted(receipt('first')); await flush();
  t.mock.timers.tick(30_000); await flush();
  owner.freeze('second', false, true).accepted(receipt('second')); await flush();
  assert.deepEqual(calls.cancelled, [calls[1].native!.requestId]);
  assert.equal(m.calls.filter(call => call.method === 'materialize').length, 1);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 0);
  finish(Response.json({})); await flush();
  assert.equal(m.calls.filter(call => call.method === 'materialize').length, 2);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
  assert.equal(calls.some(call => call.url.endsWith('/complete')), false);
  recorder.clear();
  assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
});
test('retry capture prohibition downgrades a retained lease without renewing its lifetime', async t => {
  const calls = network(t, []); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  t.mock.timers.enable({ apis: ['setTimeout'] }); const owner = recorder.attach(scope); const lease = owner.freeze('same', false, true);
  t.mock.timers.tick(59_000); assert.equal(owner.freeze('same', true, false), lease); assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
  t.mock.timers.tick(1000); lease.accepted(receipt('same')); await flush(); assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'freeze').length, 1);
});
test('four leases, destination binding and owner detach are bounded and isolated', t => {
  network(t, []); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  const a = recorder.attach(scope); const b = recorder.attach({ ...scope, relayId: 'other' });
  assert.throws(() => recorder.attach({ ...scope, teamId: 'another-team' }), /same backend/);
  for (let index = 0; index < 4; index++) (index % 2 ? a : b).freeze(String(index), false, true);
  a.freeze('fifth', false, true); assert.equal(m.calls.filter(call => call.method === 'freeze').length, 4);
  a.detach(); assert.equal(m.calls.filter(call => call.method === 'release').length, 2); assert.equal(m.calls.filter(call => call.method === 'detach').length, 1);
  recorder.clear(); assert.equal(m.calls.filter(call => call.method === 'release').length, 4); recorder.destroy(); recorder.destroy();
  assert.equal(m.calls.filter(call => call.method === 'destroy').length, 1);
});
for (const [index, pair] of [
  [{ teamId: 'a\0b', appId: 'c' }, { teamId: 'a', appId: 'b\0c' }],
  [{ teamId: 'a', appId: 'b\0c' }, { teamId: 'a\0b', appId: 'c' }],
].entries()) test(`scope binding rejects embedded-NUL identity collision ${index + 1}`, t => {
  const recorder = createRecorder(native().bridge); t.after(() => recorder.destroy());
  recorder.attach({ ...scope, ...pair[0] });
  assert.throws(() => recorder.attach({ ...scope, ...pair[1] }), /same backend/);
});
test('unknown retries and disabled capture send an omission without native export', async t => {
  const calls = network(t, [{ id: 'omitted', status: 'omitted' }, { id: 'disabled', status: 'omitted' }]); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  const owner = recorder.attach(scope); owner.freeze('retry', true, true).accepted(receipt('retry')); await flush();
  owner.freeze('disabled', false, false).accepted(receipt('disabled')); await flush();
  assert.deepEqual(calls.map(call => JSON.parse(call.init.body as string).omitted), ['retry', 'capture-disabled']);
  assert.equal(m.calls.filter(call => call.method === 'freeze' || call.method === 'materialize').length, 0);
});
test('one active recorder owns native capture; another can attach after it is destroyed', async t => {
  const calls = network(t, [{ id: 'busy', status: 'omitted' }, { id: 'ready', status: 'ready' }]);
  const a = native(); const first = createRecorder(a.bridge); const b = native(); const second = createRecorder(b.bridge);
  t.after(() => { first.destroy(); second.destroy(); }); first.attach(scope); const owner = second.attach(scope);
  owner.freeze('busy', false, true).accepted(receipt('busy')); await flush();
  assert.equal(b.calls.filter(call => call.method === 'attach' || call.method === 'freeze').length, 0);
  assert.equal(JSON.parse(calls[0].init.body as string).omitted, 'recorder-in-use');
  first.destroy(); owner.freeze('next', false, true).accepted(receipt('next')); await flush();
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 1); assert.equal(b.calls.filter(call => call.method === 'freeze').length, 1);
});
test('last enabled owner releases capture without destroying its reusable recorder', t => {
  network(t, []); const a = native(), b = native();
  const first = createRecorder(a.bridge), second = createRecorder(b.bridge);
  t.after(() => { first.destroy(); second.destroy(); });
  const owner = first.attach(scope), sibling = first.attach({ ...scope, relayId: 'other' });
  first.attach({ ...scope, enabled: false });
  const waiting = second.attach(scope), blocked = waiting.freeze('blocked', false, true);
  first.clear(); owner.detach();
  waiting.freeze('still-blocked', false, true);
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 0);
  sibling.detach();
  assert.equal(waiting.freeze('blocked', true, true), blocked);
  assert.equal(b.calls.filter(call => call.method === 'freeze').length, 0);
  waiting.freeze('new', false, true);
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 1);
  assert.equal(b.calls.filter(call => call.method === 'freeze').length, 1);
  waiting.detach();
  first.attach(scope).freeze('resumed', false, true);
  assert.equal(a.calls.filter(call => call.method === 'attach').length, 3);
  assert.equal(a.calls.filter(call => call.method === 'freeze').length, 1);
});
test('last-owner detach retains JavaScript recorder ownership until a cancelled upload settles', async t => {
  let finish!: (value: Response) => void;
  network(t, [ticket, () => new Promise(resolve => { finish = resolve; })]);
  const a = native(), b = native(), first = createRecorder(a.bridge), second = createRecorder(b.bridge);
  t.after(() => { first.destroy(); second.destroy(); });
  const owner = first.attach(scope);
  owner.freeze('uploading', false, true).accepted(receipt('uploading')); await flush();
  assert.equal(typeof finish, 'function');
  owner.detach(); first.destroy();
  const waiting = second.attach(scope);
  waiting.freeze('during-retirement', false, true);
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 0);
  assert.equal(a.calls.filter(call => call.method === 'release').length, 0);
  finish(Response.json({})); await flush();
  assert.equal(a.calls.filter(call => call.method === 'release').length, 1);
  waiting.freeze('after-retirement', false, true);
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 1);
  assert.equal(b.calls.filter(call => call.method === 'freeze').length, 1);
});

for (const action of ['clear', 'detach', 'destroy'] as const) test(`${action} revokes native replay leases without replacing an unsettled upload`, async t => {
  let finish!: (value: Response) => void;
  const calls = network(t, [ticket, () => new Promise(resolve => { finish = resolve; }), { id: 'second', status: 'ready' }]);
  const m = native(); const recorder = createRecorder(m.bridge); let replacement = recorder;
  t.after(() => { recorder.destroy(); replacement.destroy(); });
  const originalOwner = recorder.attach(scope); let owner = originalOwner;
  owner.freeze('first', false, true).accepted(receipt('first')); await flush();
  assert.equal(typeof finish, 'function'); assert.equal(m.leases.size, 1);
  const originalId = m.leases.keys().next().value!;
  if (action === 'clear') recorder.clear();
  else if (action === 'detach') originalOwner.detach();
  else recorder.destroy();
  assert.equal(m.leases.has(originalId), false, 'Lifecycle cleanup can revoke the URI before upload settlement.');
  assert.deepEqual(calls.cancelled, [calls[1].native!.requestId]);
  assert.equal(calls.some(call => call.url.endsWith('/complete')), false);

  const next = action === 'destroy' ? native() : m;
  if (action === 'destroy') replacement = createRecorder(next.bridge);
  if (action !== 'clear') owner = replacement.attach(scope);
  if (action !== 'destroy') owner.freeze('second', false, true).accepted(receipt('second'));
  else owner.freeze('during-retirement', false, true);
  await flush();
  assert.equal(m.calls.filter(call => call.method === 'materialize').length, 1);
  if (action === 'destroy') assert.equal(next.calls.filter(call => call.method === 'attach' || call.method === 'materialize').length, 0);
  assert.equal(calls.length, 2, 'No replacement upload may start while the canceled request is unsettled.');

  finish(Response.json({})); await flush();
  if (action === 'destroy') { owner.freeze('second', false, true).accepted(receipt('second')); await flush(); }
  assert.equal(next.calls.filter(call => call.method === 'materialize').length, action === 'destroy' ? 1 : 2);
  assert.equal(calls.some(call => call.url.endsWith('/complete')), false, 'The canceled upload must never finalize.');
  assert.equal(m.calls.filter(call => call.method === 'release' && call.value === originalId).length, 1);
  assert.equal(m.leases.size, 0); assert.equal(next.leases.size, 0);
  const released = m.calls.filter(call => call.method === 'release').length;
  if (action === 'clear') { recorder.clear(); recorder.clear(); }
  else if (action === 'detach') { originalOwner.detach(); originalOwner.detach(); }
  else { recorder.destroy(); recorder.destroy(); }
  assert.equal(m.calls.filter(call => call.method === 'release').length, released, 'Repeated cleanup is harmless.');
});
for (const failure of ['empty', 'throw']) test(`failed native attach (${failure}) does not reserve capture or claim another recorder is active`, async t => {
  const calls = network(t, [{ id: 'unavailable', status: 'omitted' }]);
  const a = native(), b = native();
  a.bridge.attach = () => { if (failure === 'throw') throw new Error('Native unavailable'); return ''; };
  const first = createRecorder(a.bridge), second = createRecorder(b.bridge);
  t.after(() => { first.destroy(); second.destroy(); });
  first.attach(scope).freeze('unavailable', false, true).accepted(receipt('unavailable')); await flush();
  assert.equal(JSON.parse(calls[0].init.body as string).omitted, 'capture-unavailable');
  second.attach(scope).freeze('available', false, true);
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 1);
  assert.equal(b.calls.filter(call => call.method === 'freeze').length, 1);
});
test('a disabled-only recorder does not reserve native capture when attaching or freezing', t => {
  const a = native(); const disabled = createRecorder(a.bridge); const b = native(); const enabled = createRecorder(b.bridge);
  t.after(() => { disabled.destroy(); enabled.destroy(); });
  disabled.attach({ ...scope, enabled: false }).freeze('disabled', false, true);
  enabled.attach(scope).freeze('enabled', false, true);
  assert.equal(a.calls.filter(call => call.method === 'attach' || call.method === 'freeze').length, 0);
  assert.equal(b.calls.filter(call => call.method === 'attach').length, 1);
  assert.equal(b.calls.filter(call => call.method === 'freeze').length, 1);
});
test('offline preview exports existing history without a receipt or network and borrows one temporary clip', async t => {
  const calls = network(t, []); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  recorder.attach(scope);
  const clip = await recorder.preview();
  assert.equal(clip.uri, video.uri); assert.equal(clip.byteSize, video.byteSize); assert.equal(clip.width, video.width);
  assert.equal(clip.height, video.height); assert.equal(clip.durationMs, video.durationMs);
  assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'freeze').length, 0);
  assert.equal(m.calls.filter(call => call.method === 'preview').length, 1); assert.equal(m.calls.filter(call => call.method === 'materialize').length, 1);
  assert.equal((await recorder.preview()).omitted, 'resource-pressure');
  clip.release(); clip.release(); await flush();
  assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
  const next = await recorder.preview(); next.release(); await flush();
  assert.equal(m.calls.filter(call => call.method === 'preview').length, 2); assert.equal(calls.length, 0);
});
test('offline preview uses the same worker behind accepted media and never sends its own request', async t => {
  const calls = network(t, [{ id: 'event-media', status: 'ready' }]); const m = native(); let finish!: (value: string) => void;
  let materializations = 0;
  m.bridge.materialize = value => {
    m.calls.push({ method: 'materialize', value });
    return ++materializations === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(JSON.stringify(video));
  };
  const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy()); const owner = recorder.attach(scope);
  owner.freeze('event', false, true).accepted(receipt('event'));
  const pending = recorder.preview(); await flush();
  assert.equal(materializations, 1); assert.equal(calls.length, 0);
  finish(JSON.stringify(video)); const clip = await pending; await flush();
  assert.equal(materializations, 2); assert.equal(calls.length, 1); assert.equal(JSON.parse(calls[0].init.body as string).submissionId, 'event');
  clip.release();
});
test('preview can bind after a retiring recorder temporarily rejected native attachment', async t => {
  const calls = network(t, []); const m = native(); let attempts = 0;
  m.bridge.attach = value => { m.calls.push({ method: 'attach', value }); return ++attempts === 1 ? '' : 'later-owner'; };
  const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy()); const owner = recorder.attach(scope);
  const clip = await recorder.preview(); assert.equal(clip.uri, video.uri); clip.release(); await flush();
  owner.freeze('event', false, true);
  assert.equal(attempts, 2); assert.equal(m.calls.filter(call => call.method === 'freeze').length, 1); assert.equal(calls.length, 0);
});
test('clear cancels pending preview and invalidates borrowed files without waiting for a late materializer', async t => {
  const calls = network(t, []); const m = native(); let finish!: (value: string) => void;
  m.bridge.materialize = value => { m.calls.push({ method: 'materialize', value }); return new Promise(resolve => { finish = resolve; }); };
  const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy()); recorder.attach(scope);
  const pending = recorder.preview(); recorder.clear();
  assert.equal((await pending).omitted, 'cancelled');
  finish(JSON.stringify(video)); await flush();
  assert.equal(calls.length, 0); assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
  m.bridge.materialize = async () => JSON.stringify(video);
  const clip = await recorder.preview(); recorder.clear(); clip.release(); await flush();
  assert.equal(m.calls.filter(call => call.method === 'release').length, 2);
});
test('offline previews respect attachment policy, expiry, media validation and the shared lease count', async t => {
  const calls = network(t, []); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  assert.ok((await recorder.preview()).omitted);
  const owner = recorder.attach(scope);
  for (let index = 0; index < 4; index++) owner.freeze(String(index), false, true);
  assert.equal((await recorder.preview()).omitted, 'resource-pressure'); recorder.clear();
  m.bridge.materialize = async () => JSON.stringify({ ...video, width: 721 });
  assert.equal((await recorder.preview()).omitted, 'capture-failed'); await flush();
  m.bridge.materialize = async () => JSON.stringify({ omitted: 'no-history', width: 0, height: 0, durationMs: 0 });
  const unavailable = await recorder.preview(); assert.equal(unavailable.omitted, 'no-history'); assert.equal(unavailable.byteSize, 0); await flush();
  m.bridge.materialize = async () => JSON.stringify(video);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clip = await recorder.preview(); await flush(); const before = m.calls.filter(call => call.method === 'release').length;
  t.mock.timers.tick(60_000); clip.release();
  assert.equal(m.calls.filter(call => call.method === 'release').length, before + 1); assert.equal(calls.length, 0);
  recorder.destroy(); assert.equal((await recorder.preview()).omitted, 'destroyed');
});
test('malformed storage URLs never receive credentials or video', async t => {
  for (const url of ['https://storage.example.test/#', 'https:storage.example.test', 'https://user:password@storage.example.test/']) {
    const calls = network(t, [{ ...ticket, upload: { ...ticket.upload, url } }]);
    await assert.rejects(sendReplay(scope, 'one', video, new AbortController().signal));
    assert.equal(calls.length, 1); assert.equal(calls[0].url, `${scope.baseUrl}/v1/sdk/teams/team/relays/contact/replays`);
  }
});

test('invalid native media cannot obtain an upload ticket', async t => {
  const calls = network(t, []);
  for (const change of [{ width: 721 }, { width: 719 }, { byteSize: 2 * 1024 * 1024 + 1 }, { endedBeforeEventMs: 500 }, { durationMs: 0 }, { uri: 'https://not-local.test/file' }]) {
    await assert.rejects(sendReplay(scope, 'id', { ...video, ...change }, new AbortController().signal));
  }
  assert.equal(calls.length, 0);
});

test('elapsed leases cannot resume after suspension even before timer callbacks run', async t => {
  let now = 1000; t.mock.method(Date, 'now', () => now);
  const calls = network(t, [{ id: 'expired', status: 'omitted' }]); const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  const owner = recorder.attach(scope); owner.freeze('old', false, true);
  now += 60_001;
  owner.freeze('old', true, true).accepted(receipt('old')); await flush();
  assert.equal(m.calls.filter(call => call.method === 'freeze').length, 1);
  assert.equal(JSON.parse(calls[0].init.body as string).omitted, 'retry');
});

test('a suspended media job cannot begin its next network step after its deadline', async t => {
  let now = 1000; t.mock.method(Date, 'now', () => now);
  const calls = network(t, [async () => { now += 30_001; return Response.json(ticket); }]);
  const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy());
  recorder.attach(scope).freeze('one', false, true).accepted(receipt('one')); await flush();
  assert.equal(calls.length, 1);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 0);
});

test('unconfirmed completion retains the same artifact for an explicit retry', async t => {
  const calls = network(t, [ticket, {}, { id: 'wrong', status: 'ready' }, { id: 'media', status: 'ready' }]);
  const m = native(); const recorder = createRecorder(m.bridge); t.after(() => recorder.destroy()); const owner = recorder.attach(scope);
  const lease = owner.freeze('one', false, true); lease.accepted(receipt('one')); await flush();
  assert.equal(m.calls.filter(call => call.method === 'release').length, 0);
  owner.freeze('one', true, true).accepted(receipt('one')); await flush();
  assert.equal(calls.length, 4); assert.equal(m.calls.filter(call => call.method === 'materialize').length, 1);
  assert.equal(m.calls.filter(call => call.method === 'release').length, 1);
});
