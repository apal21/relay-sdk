import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import type { ReplayRecorder as WebRecorder, ReplayPreview as WebPreview } from '@feedbackrelay/web/replay';
import type { NativeBridge, ReplayOptions } from '../src/client';

const state = {
  nativeReads: 0,
  native: {
    create: () => 'recorder', attach: () => 'owner', freeze: () => 'lease', preview: () => 'preview', getCurrentFPS: () => 1,
    materialize: async () => '{}', release: () => true, detach: () => true, clear: () => true, destroy: () => true,
  } satisfies NativeBridge,
  web: (_options: ReplayOptions): WebRecorder => { throw new Error('Missing browser fixture.'); },
};
Object.assign(globalThis, { [Symbol.for('relay.replay.entrypoints')]: state });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') return { url: 'relay-replay:entry-native', shortCircuit: true };
    if (specifier === '@feedbackrelay/web/replay') return { url: 'relay-replay:entry-web', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'relay-replay:entry-native') return { format: 'commonjs', shortCircuit: true,
      source: 'exports.TurboModuleRegistry={get(){const state=globalThis[Symbol.for("relay.replay.entrypoints")];state.nativeReads++;return state.native}}' };
    if (url === 'relay-replay:entry-web') return { format: 'module', shortCircuit: true,
      source: 'export const createReplayRecorder=options=>globalThis[Symbol.for("relay.replay.entrypoints")].web(options)' };
    return next(url, context);
  },
});

test('native imports do not look up the module until the recorder is created', async () => {
  const entry = await import('../src/index');
  assert.equal(state.nativeReads, 0);
  const recorder = entry.createReplayRecorder();
  assert.equal(state.nativeReads, 1);
  assert.equal(recorder.currentFPS, 1);
  recorder.destroy();
});

test('browser entry delegates replay hooks and preserves the actual Blob preview', async t => {
  const entry = await import('../src/browser.mts');
  const before = state.nativeReads;
  const calls: unknown[] = [];
  const video = new Blob(['video'], { type: 'video/mp4' });
  let released = false;
  let clip: WebPreview = {
    video, width: 720, height: 400, durationMs: 1000, startedBeforeEventMs: 1100, endedBeforeEventMs: 100,
    release() { if (!released) { released = true; calls.push('release'); } },
  };
  const lease = { accepted(receipt: unknown) { calls.push(receipt); }, cancel() { calls.push('cancel'); } };
  const owner = { freeze: () => lease, detach() { calls.push('detach'); } };
  const web: WebRecorder = {
    currentFPS: 3,
    attach(scope) { calls.push(scope); return owner; },
    preview: async () => clip,
    clear() { calls.push('clear'); }, destroy() { calls.push('destroy'); },
  };
  state.web = options => { calls.push(options); return web; };
  t.mock.method(URL, 'createObjectURL', () => { throw new Error('The SDK must not create preview object URLs.'); });
  const recorder = entry.createReplayRecorder({ fps: 3 });
  assert.deepEqual(calls.shift(), { fps: 3 });
  assert.equal(recorder.currentFPS, 3);
  const scope = { baseUrl: 'https://example.test', teamId: 'team', relayId: 'relay', appId: 'app', publishableKey: 'pk_test', enabled: true };
  const attached = recorder.attach(scope);
  assert.deepEqual(calls.shift(), { ...scope, privateSelectors: [] });
  assert.equal(attached.freeze('submission', false, true), lease);
  const selectors = ['[data-private]'];
  recorder.attach({ ...scope, privateSelectors: selectors });
  assert.deepEqual(calls.shift(), { ...scope, privateSelectors: selectors });
  const preview = await recorder.preview();
  assert.equal(preview.video, video); assert.equal(preview.uri, undefined);
  assert.equal(preview.byteSize, video.size); assert.equal(preview.width, 720); assert.equal(preview.height, 400);
  assert.equal(preview.durationMs, 1000); assert.equal(preview.startedBeforeEventMs, 1100); assert.equal(preview.endedBeforeEventMs, 100);
  preview.release(); preview.release(); assert.deepEqual(calls.splice(0), ['release']);
  clip = { omitted: 'unsupported', release() {} };
  const omitted = await recorder.preview();
  assert.equal(omitted.omitted, 'unsupported'); assert.equal(omitted.video, undefined); assert.equal(omitted.uri, undefined);
  assert.equal(omitted.byteSize, 0); assert.equal(omitted.width, 0); assert.equal(omitted.height, 0); assert.equal(omitted.durationMs, 0);
  recorder.clear(); recorder.destroy(); assert.deepEqual(calls, ['clear', 'destroy']);
  assert.equal(state.nativeReads, before);
});
