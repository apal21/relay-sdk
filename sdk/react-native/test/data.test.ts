import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloneContext, cloneData, prepareData } from '../src/data';
import { URIFormData } from './form-data';

test('raw JSON stays typed, untrimmed, unredacted and detached', () => {
  const value = { text: '  text  ', count: 0, checked: false, password: 'explicit data', nested: ['one'], empty: null };
  const result = cloneData(value); value.nested.push('changed');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { text: '  text  ', count: 0, checked: false, password: 'explicit data', nested: ['one'], empty: null });
});
test('shared acyclic objects copy independently; cycles reject', () => {
  const shared = { value: 1 }; const result = cloneData({ a: shared, b: shared }) as Record<string, unknown>;
  assert.notEqual(result.a, result.b); const cycle: unknown[] = []; cycle.push(cycle); assert.throws(() => cloneData(cycle), TypeError);
});
test('accessors, symbols, sparse arrays and unsupported objects reject without coercion', () => {
  let called = 0;
  const getter = { get value() { called++; return 1; } };
  const coercion = { toJSON() { called++; return {}; } };
  for (const value of [getter, coercion, { [Symbol('key')]: 1 }, [ , 1], undefined, NaN, Infinity, 1n, new Date(), new Error(), new Map()]) {
    assert.throws(() => cloneData(value), TypeError);
  }
  assert.equal(called, 0);
});
test('depth, node count and exact UTF-8 byte bounds reject oversize safely', () => {
  assert.equal((cloneData('x'.repeat(65534)) as string).length, 65534);
  assert.throws(() => cloneData('x'.repeat(65535)), TypeError);
  assert.throws(() => cloneData('😀'.repeat(20000)), TypeError);
  let deep: unknown = null; for (let index = 0; index < 34; index++) deep = { child: deep };
  assert.throws(() => cloneData(deep), TypeError);
  assert.throws(() => cloneData(Array.from({ length: 10001 }, () => 0)), TypeError);
});
test('prototype-like keys remain own data and context requires a plain object', () => {
  const result = cloneData(JSON.parse('{"__proto__":{"polluted":true},"constructor":"data"}')) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(result), null); assert.equal(Object.hasOwn(result, '__proto__'), true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  for (const value of [null, [], 'text', new Date()]) assert.throws(() => cloneContext(value), TypeError);
});

test('automatic selection preserves JSON and describes errors, custom values and cycles', () => {
  const raw = { type: 'error', value: { uri: 'file:///not-an-attachment', password: 'explicit' }, truncated: false };
  assert.deepEqual(JSON.parse(JSON.stringify(prepareData(raw))), { kind: 'data', data: raw });
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  for (const value of [new Error('Problem'), cycle, new Date(), new Set([1]), undefined, NaN]) assert.equal(prepareData(value).kind, 'diagnostic');
  const revoked = Proxy.revocable({}, {}); revoked.revoke();
  for (const value of [revoked.proxy, new Proxy({}, { getPrototypeOf() { throw new Error('Unavailable'); } })]) assert.equal(prepareData(value).kind, 'diagnostic');
  const deep: unknown[] = []; let cursor = deep; for (let index = 0; index < 34; index++) { const next: unknown[] = []; cursor.push(next); cursor = next; }
  for (const value of ['x'.repeat(65535), deep, Array.from({ length: 10001 }, () => null)]) assert.throws(() => prepareData(value), /limit|64 KiB/);
});

test('native FormData preserves order, repeated text fields and detached URI metadata', t => {
  const original = globalThis.FormData; globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; });
  const form = new URIFormData(); const file = { uri: 'file:///cache/a.png', name: 'a"雪.png', type: 'image/png' };
  form.append('tag', 'one'); form.append('tag', 'two'); form.append('upload', file); form.append('empty', '');
  const prepared = prepareData(form); file.uri = 'file:///changed'; form.append('late', 'ignored');
  assert.equal(prepared.kind, 'data'); assert.equal(prepared.data, undefined);
  assert.deepEqual(prepared.parts, [['tag', 'one'], ['tag', 'two'], ['upload', { uri: 'file:///cache/a.png', name: 'a"雪.png', type: 'image/png' }], ['empty', '']]);
});

test('native multipart validates reserved names, header metadata and exact text limits', t => {
  const original = globalThis.FormData; globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; });
  const part = (name: string, value: unknown) => { const form = new URIFormData(); form.append(name, value); return form; };
  assert.equal(prepareData(part('x', 'a'.repeat(65535))).parts?.length, 1);
  for (const [name, value] of [['_relay_metadata', 'x'], ['_relay_key', 'x'], ['bad"name', 'x'], ['bad\nname', 'x'], ['x'.repeat(129), 'x'], ['x', 'a'.repeat(65536)], ['file', { uri: 'https://remote.test/a' }], ['file', { uri: 'file:///a', name: 'x'.repeat(256) }], ['file', { uri: 'file:///a', type: 'image/png\r\nInjected: yes' }]] as [string, unknown][]) {
    assert.throws(() => prepareData(part(name, value)), TypeError);
  }
  const many = new URIFormData(); for (let index = 0; index < 1001; index++) many.append('x', '');
  assert.throws(() => prepareData(many), /1,000/);
  const files = new URIFormData(); for (let index = 0; index < 11; index++) files.append('file', { uri: 'file:///a' });
  assert.equal(prepareData(files).parts?.length, 11); // Product file limits arrive from the service.
});
test('native multipart rejects lone UTF-16 units without changing JSON or valid pairs', t => {
  const original = globalThis.FormData; globalThis.FormData = URIFormData as unknown as typeof FormData;
  t.after(() => { globalThis.FormData = original; });
  for (const malformed of ['\ud800', '\udc00', 'before\ud800after']) {
    for (const [name, value] of [[malformed, 'text'], ['text', malformed], ['file', { uri: 'file:///cache/a.txt', name: malformed, type: 'text/plain' }], ['file', { uri: `file:///cache/a${malformed}.txt`, name: 'valid.txt', type: 'text/plain' }]] as [string, unknown][]) {
      const form = new URIFormData(); form.append(name, value); assert.throws(() => prepareData(form), /well-formed Unicode/);
    }
    assert.equal((prepareData({ text: malformed }).data as Record<string, unknown>).text, malformed);
  }
  const form = new URIFormData(); form.append('🙂', '雪🙂'); form.append('file', { uri: 'file:///cache/a.png', name: '雪🙂.png', type: 'image/png' });
  assert.deepEqual(prepareData(form).parts, form.parts);
});
