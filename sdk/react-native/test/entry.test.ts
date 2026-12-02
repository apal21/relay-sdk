import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

test('default entry imports without loading React Native and looks up native only at creation', async t => {
  const state = { lookups: 0, identityReads: 0, native: {
    getAppId() { state.identityReads++; return 'native.example'; },
  } };
  const key = Symbol.for('relay.test.native-entry');
  const runtime = globalThis as typeof globalThis & { [key]?: typeof state };
  runtime[key] = state; t.after(() => { delete runtime[key]; });
  let loads = 0;
  registerHooks({
    resolve(specifier, context, next) {
      return specifier === 'react-native' ? { url: 'relay-test:native-entry', shortCircuit: true } : next(specifier, context);
    },
    load(url, context, next) {
      if (url !== 'relay-test:native-entry') return next(url, context);
      loads++;
      return { format: 'commonjs', shortCircuit: true, source: 'exports.TurboModuleRegistry = { get(name) { if (name !== "RelaySDK") throw Error("Unexpected native module"); const state = globalThis[Symbol.for("relay.test.native-entry")]; state.lookups++; return state.native; } };' };
    },
  });
  const { createRelayClient } = await import('../src/index');
  assert.equal(loads, 0); assert.equal(state.lookups, 0);
  const client = createRelayClient({ teamId: 'team', relayId: 'relay', publishableKey: 'pk_example' });
  assert.equal(loads, 1); assert.equal(state.lookups, 1); assert.equal(state.identityReads, 1);
  client.destroy();
});
