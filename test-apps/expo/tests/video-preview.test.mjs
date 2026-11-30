import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appRequire = createRequire(resolve(root, 'package.json'));
const toolsRequire = createRequire(resolve(root, '../../sdk/web/package.json'));
const { build } = toolsRequire('esbuild');
const { JSDOM } = toolsRequire('jsdom');
const React = appRequire('react');
const { createRoot } = appRequire('react-dom/client');
const { act, StrictMode, createElement } = React;

// Exercise the real component and React lifecycle without a native video decoder.
const { outputFiles } = await build({
  entryPoints: [resolve(root, 'VideoPreview.tsx')], bundle: true, write: false,
  format: 'cjs', platform: 'node', external: ['react', 'react/*'],
  plugins: [{ name: 'video-player-test', setup(builder) {
    builder.onResolve({ filter: /^react-native$/ }, () => ({ path: 'react-native', namespace: 'native-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'native-test' }, () => ({ contents:
      "const React = require('react'); exports.Text = ({ children }) => React.createElement('span', null, children);" }));
    builder.onResolve({ filter: /^expo-video$/ }, () => ({ path: 'expo-video', namespace: 'test' }));
    builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `
      const React = require('react');
      exports.createVideoPlayer = source => globalThis.__relayPreviewTest.create(source);
      exports.VideoView = ({ player }) => {
        globalThis.__relayPreviewTest.check(player);
        React.useLayoutEffect(() => globalThis.__relayPreviewTest.check(player), [player]);
        return React.createElement('div', { 'data-player': player.id });
      };
    ` }));
  } }],
});
const compiled = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(compiled, compiled.exports, appRequire);
const VideoPreview = compiled.exports.default;

function fixture() {
  const state = { players: [], invalidViews: [], invalidUses: [], events: [], pending: [], deferStops: false, failCreate: false, failStop: false };
  state.check = player => { if (player.released) state.invalidViews.push(player.id); };
  state.create = source => {
    if (state.failCreate) throw new Error('Decoder unavailable');
    const player = {
      id: state.players.length + 1, released: false, releaseCalls: 0,
      pause() { if (this.released) state.invalidUses.push(this.id); assert.equal(this.released, false); state.events.push(`pause:${this.id}`); },
      replaceAsync(value) {
        if (this.released) state.invalidUses.push(this.id);
        assert.equal(this.released, false);
        state.events.push(`replace:${this.id}:${value === null ? 'null' : 'source'}`);
        if (state.failStop) return Promise.reject(new Error('Decoder already stopped'));
        if (value === null && state.deferStops) return new Promise(resolve => state.pending.push(resolve));
        return Promise.resolve();
      },
      release() {
        this.releaseCalls++;
        assert.equal(this.released, false, 'Each player is released only once');
        this.released = true; state.events.push(`release:${this.id}`);
      },
    };
    state.players.push(player);
    return player;
  };
  return state;
}

test('local replay preview owns players safely through React cleanup', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const saved = new Map();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const render = (root, clip) => act(async () => {
    root.render(createElement(StrictMode, null, clip ? createElement(VideoPreview, { key: clip.uri, clip }) : null));
  });
  const clip = name => ({ uri: `file:///${name}.mp4`, byteSize: 10, width: 10, height: 10, durationMs: 1000 });
  const run = async body => {
    const state = fixture(); globalThis.__relayPreviewTest = state;
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    try { await body(state, root, container); }
    finally { await act(async () => root.unmount()); container.remove(); }
    assert.deepEqual(state.invalidViews, [], 'A view must never receive a released player');
    assert.deepEqual(state.invalidUses, [], 'Cleanup must never call a released player');
    assert.ok(state.players.every(player => player.released && player.releaseCalls === 1), 'Unmount releases every player once');
  };
  try {
    await t.test('StrictMode renders the live replacement player', () => run(async (state, root, container) => {
      await render(root, clip('first'));
      assert.equal(state.players.length, 2, 'StrictMode replays effect setup and cleanup');
      assert.equal(state.players[0].released, true);
      assert.equal(state.players[1].released, false);
      assert.equal(container.firstElementChild.dataset.player, String(state.players[1].id));
    }));
    await t.test('repeated previews release each old player', () => run(async (state, root) => {
      for (let index = 0; index < 4; index++) await render(root, clip(`preview-${index}`));
      assert.equal(state.players.filter(player => !player.released).length, 1);
      await render(root, null);
      assert.ok(state.players.every(player => player.released));
    }));
    await t.test('stop waits for source detachment and stays safe after unmount', () => run(async (state, root) => {
      const preview = clip('pending'); await render(root, preview);
      const player = state.players.at(-1); state.deferStops = true;
      const first = preview.stop(); const second = preview.stop();
      await act(async () => { await Promise.resolve(); });
      let deleted = false;
      const releaseFile = first.then(() => { deleted = true; state.events.push('delete-file'); });
      await render(root, null);
      assert.equal(deleted, false); assert.equal(player.released, false);
      assert.equal(state.pending.length, 1, 'Concurrent stops share one source-detachment operation');
      await act(async () => { state.pending.shift()(); await Promise.all([first, second, releaseFile]); });
      assert.equal(player.released, true); assert.equal(deleted, true);
      await preview.stop();
      assert.equal(state.events.filter(value => value === `release:${player.id}`).length, 1);
    }));
    await t.test('an unavailable player leaves no view or uncaught error', () => run(async (state, root, container) => {
      state.failCreate = true;
      await render(root, clip('unavailable'));
      assert.equal(container.querySelector('[data-player]'), null);
      assert.match(container.textContent, /playback is unavailable/);
    }));
    await t.test('a stop failure still releases the player', () => run(async (state, root) => {
      await render(root, clip('stop-failure')); state.failStop = true;
      await render(root, null);
      assert.ok(state.players.every(player => player.released));
    }));
  } finally {
    delete globalThis.__relayPreviewTest;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  }
});
