import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

test('a late helper script cannot replace the active replay registry', () => {
  const code = readFileSync(new URL('../../flutter-replay/assets/relay_replay.js', import.meta.url), 'utf8');
  const context = createContext({});
  runInContext(code, context);
  const first = context.RelayFlutterReplay;
  assert.equal(typeof first?.create, 'function');
  runInContext(code, context);
  assert.equal(context.RelayFlutterReplay, first);
});
