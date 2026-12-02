import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repositoryRoot } from './release-config.mjs';

// Exercise the public package names in an isolated host without native peers.
export function checkNpmConsumers(archives) {
  const host = mkdtempSync(join(tmpdir(), 'relay-npm-consumer-'));
  try {
    writeFileSync(join(host, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    execFileSync('npm', ['install', '--ignore-scripts', '--strict-peer-deps', '--no-audit', '--no-fund', ...archives], { cwd: host, stdio: 'pipe' });
    for (const peer of ['react', 'react-native']) {
      if (existsSync(join(host, 'node_modules', peer))) throw new Error(`Browser installation unexpectedly added ${peer}.`);
    }
    const version = JSON.parse(readFileSync(join(host, 'node_modules/@feedbackrelay/web/package.json'), 'utf8')).version;
    writeFileSync(join(host, 'ssr.mjs'), `
      import assert from 'node:assert/strict';
      import { createRelayClient, RelaySendError } from '@feedbackrelay/react-native';
      import { createReplayRecorder } from '@feedbackrelay/react-native-replay';
      assert.equal(typeof window, 'undefined');
      assert.equal(typeof document, 'undefined');
      assert.equal(typeof createRelayClient, 'function');
      assert.equal(typeof createReplayRecorder, 'function');
      assert.equal(typeof RelaySendError, 'function');
      const client = createRelayClient({ teamId: 'team', relayId: 'contact', publishableKey: 'pk_example' });
      await assert.rejects(client.send({}), error => error instanceof RelaySendError && /browser/.test(error.message));
      client.destroy();
      const replay = createReplayRecorder();
      assert.equal(replay.currentFPS, undefined); replay.clear(); replay.destroy();
      console.log('Default package factories are SSR-safe without React Native installed.');
    `);
    execFileSync(process.execPath, [join(host, 'ssr.mjs')], { cwd: host, stdio: 'inherit' });
    execFileSync(process.execPath, ['--conditions=react-native', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { createRelayClient } from '@feedbackrelay/react-native';
      import { createReplayRecorder } from '@feedbackrelay/react-native-replay';
      for (const name of ['@feedbackrelay/react-native', '@feedbackrelay/react-native-replay']) {
        assert.ok(import.meta.resolve(name).endsWith('/lib/index.js'));
      }
      assert.equal(typeof createRelayClient, 'function'); assert.equal(typeof createReplayRecorder, 'function');
    `], { cwd: host, stdio: 'inherit' });
    writeFileSync(join(host, 'browser.mjs'), `
      import assert from 'node:assert/strict';
      import { createRelayClient, RelaySendError } from '@feedbackrelay/react-native';
      import { createReplayRecorder } from '@feedbackrelay/react-native-replay';
      const config = { teamId: 'team', relayId: 'contact', publishableKey: 'pk_example', screenshot: false };
      const server = createRelayClient(config);
      await assert.rejects(server.send({}), error => error instanceof RelaySendError && /browser/.test(error.message));
      server.destroy();
      const replay = createReplayRecorder();
      assert.equal(replay.currentFPS, undefined);
      replay.clear(); replay.destroy();
      globalThis.window = { location: new URL('https://example.test:8443/private?token=secret#fragment') };
      globalThis.document = {};
      const requests = [];
      globalThis.fetch = async (url, init) => {
        const multipart = init.body instanceof FormData;
        const report = JSON.parse(multipart ? init.body.get('_relay_metadata') : init.body);
        requests.push({ url, init, report });
        return Response.json({ receipt: { id: 'accepted', submissionId: report.submissionId, receivedAt: '2026-12-02T00:00:00Z' } });
      };
      const client = createRelayClient(config);
      await client.send({ count: 0, optional: null });
      const first = requests.at(-1);
      assert.deepEqual(first.report.data, { count: 0, optional: null });
      assert.equal(first.report.app.id, 'https://example.test:8443');
      assert.equal(first.report.sdk.platform, 'web');
      assert.equal(first.report.sdk.version, ${JSON.stringify(version)});
      assert.equal(first.init.headers['X-Relay-Key'], 'pk_example');
      const cycle = {}; cycle.self = cycle;
      await client.send(cycle);
      assert.deepEqual(requests.at(-1).report.data.value.self, { $ref: '#' });
      await client.send(new Error('Example'));
      assert.equal(requests.at(-1).report.data.type, 'error');
      const form = new FormData(); form.append('tag', 'one'); form.append('tag', 'two');
      form.append('file', new Blob([new Uint8Array([0, 255])], { type: 'application/octet-stream' }), 'bytes.bin');
      await client.send(form);
      const sent = requests.at(-1).init.body;
      assert.ok(sent instanceof FormData);
      assert.deepEqual(sent.getAll('tag'), ['one', 'two']);
      assert.deepEqual(new Uint8Array(await sent.get('file').arrayBuffer()), new Uint8Array([0, 255]));
      assert.equal(form.has('_relay_metadata'), false);
      client.destroy();
      console.log('Browser package conditions, inferred identity, JSON, diagnostics and binary FormData passed.');
    `);
    execFileSync(process.execPath, ['--conditions=browser', join(host, 'browser.mjs')], { cwd: host, stdio: 'inherit' });
    writeFileSync(join(host, 'consumer.mts'), `
      import { createRelayClient, RelaySendError, type RelayConfiguration, type RelayErrorCode } from '@feedbackrelay/react-native';
      import { createReplayRecorder } from '@feedbackrelay/react-native-replay';
      const recorder = createReplayRecorder({ fps: 'auto' });
      const configuration: RelayConfiguration = { teamId: 'team', relayId: 'contact', publishableKey: 'pk_example', replay: recorder };
      const client = createRelayClient(configuration);
      client.send({ message: 'Hello' }, { onCollected(json, image) { if (typeof image === 'string') image.toUpperCase(); else image?.arrayBuffer(); } });
      const overridden = createRelayClient({ ...configuration, appId: 'com.example.app' });
      async function preview() { const clip = await recorder.preview(); clip.uri?.toUpperCase(); clip.video?.arrayBuffer(); clip.release(); }
      async function report() { try { await client.send(new Error('Error')); } catch (error) { if (error instanceof RelaySendError) { const code: RelayErrorCode = error.code; return error.submissionId + code; } } }
      overridden.destroy();
    `);
    const compiler = join(repositoryRoot, 'sdk/react-native/node_modules/typescript/bin/tsc');
    const options = ['--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--lib', 'ES2022,DOM', join(host, 'consumer.mts')];
    for (const conditions of [[], ['--customConditions', 'browser']]) {
      execFileSync(process.execPath, [compiler, ...options, ...conditions], { cwd: host, stdio: 'inherit' });
    }
    // Version-only fixtures check optional native peers without installing their runtime trees.
    const peers = [['react', '19.2.3'], ['react-native', '0.86.3']].map(([name, version]) => {
      const path = join(host, 'native-peers', name); mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version }));
      return path;
    });
    execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--strict-peer-deps', '--no-audit', '--no-fund', ...peers], { cwd: host, stdio: 'pipe' });
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
}
