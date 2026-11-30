import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotPayload, utf8ByteSize } from '../src/payload';

test('payloads preserve scalars and reference paths without invoking getters or toJSON', () => {
  let called = 0;
  const shared = { value: 42 };
  const input: Record<string, unknown> = { shared, again: shared, get unavailable() { called++; throw new Error('getter'); }, toJSON() { called++; return {}; } };
  input.self = input;
  const payload = snapshotPayload(input);
  const value = JSON.parse(JSON.stringify(payload)).value;
  assert.deepEqual(value.again, { $ref: '#/shared' }); assert.deepEqual(value.self, { $ref: '#' });
  assert.equal(called, 0);
  assert.deepEqual(snapshotPayload('hello'), { type: 'string', value: 'hello', truncated: false });
  assert.deepEqual(snapshotPayload(123n).value, { $type: 'bigint', value: '123' });
  assert.deepEqual(snapshotPayload(NaN).value, { $type: 'number', value: 'NaN' });
});

test('error data includes causes, stacks and extra fields with secret redaction', () => {
  const error = Object.assign(new Error('outer', { cause: new Error('inner') }), { accessToken: 'relay-test-access-token', tokenCount: 12 });
  const payload = snapshotPayload(error); const value = payload.value as Record<string, unknown>;
  assert.equal(payload.type, 'error'); assert.equal(value.message, 'outer'); assert.equal(typeof value.stack, 'string');
  assert.equal((value.cause as Record<string, unknown>).message, 'inner');
  assert.deepEqual(value.accessToken, { $type: 'redacted' }); assert.equal(value.tokenCount, 12);
  assert.ok(!JSON.stringify(payload).includes('relay-test-access-token'));
});

test('maps, sets, binary data and unreadable proxies remain JSON safe', () => {
  const payload = snapshotPayload({ map: new Map<unknown, unknown>([[1, 'one'], ['password', 'private']]), set: new Set([1, 2]), binary: new Uint8Array([1, 2]) });
  const value = payload.value as Record<string, unknown>;
  assert.deepEqual(value.map, { $type: 'map', values: [[1, 'one'], ['password', { $type: 'redacted' }]] });
  assert.deepEqual(value.binary, { $type: 'bytes', byteLength: 2 });
  const bytes = new Uint8Array(5);
  Object.defineProperty(bytes, 'byteLength', { get() { throw new Error('Custom getter must not run'); } });
  assert.deepEqual(snapshotPayload(bytes).value, { $type: 'bytes', byteLength: 5 });
  const revoked = Proxy.revocable(() => {}, {}); revoked.revoke();
  assert.doesNotThrow(() => JSON.stringify(snapshotPayload(revoked.proxy)));
  assert.deepEqual(JSON.parse(JSON.stringify(snapshotPayload({ good: 42, unreadable: revoked.proxy }))).value, { good: 42, unreadable: { $type: 'unavailable' } });
  const error = new Error('Keep this message');
  Object.defineProperty(error, 'constructor', { value: revoked.proxy });
  assert.equal((snapshotPayload(error).value as Record<string, unknown>).message, 'Keep this message');
});

test('payload traversal and wire size stay bounded', () => {
  const deep: Record<string, unknown> = {}; let next = deep;
  for (let i = 0; i < 100; i++) { const child = {}; next.child = child; next = child; }
  for (const input of [deep, Array.from({ length: 10000 }, (_, index) => ({ index })), '🙂'.repeat(100000), 10n ** 10000n]) {
    const payload = snapshotPayload(input);
    assert.equal(payload.truncated, true); assert.ok(utf8ByteSize(JSON.stringify(payload)) <= 32 * 1024);
  }
});

test('an error marks truncation whenever the byte budget omits later details', () => {
  const error = new Error();
  for (const key of ['name', 'message', 'stack', 'cause']) Object.defineProperty(error, key, { value: 'x'.repeat(6067) });
  Object.defineProperty(error, 'code', { value: 'kept' });
  const payload = snapshotPayload(error);
  assert.ok(payload.truncated || (payload.value as Record<string, unknown>).code === 'kept');
});
