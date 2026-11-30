import { strict as assert } from 'node:assert';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkRelease, createOutputDirectory, repositoryRoot } from './release-config.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'relay-release-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['sdk/web/package.json', 'sdk/react-native/package.json', 'sdk/react-native-replay/package.json',
    'sdk/web/src/index.ts', 'sdk/web/src/types.ts', 'sdk/react-native/src/client.ts',
    'sdk/ios/Sources/RelaySDK/Models.swift', 'sdk/android/library/src/main/java/app/feedbackrelay/sdk/RelayModels.kt', 'sdk/android/build.gradle.kts'];
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repositoryRoot, file), join(root, file));
  }
  return root;
}

test('release metadata and SDK-reported versions agree', () => assert.equal(checkRelease().packages.length, 3));
test('refuses an unpublished private package', t => {
  const root = fixture(t);
  const path = join(root, 'sdk/react-native/package.json');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), private: true }));
  assert.throws(() => checkRelease(root), /distribution metadata/);
});
test('refuses a mismatched native diagnostic version', t => {
  const root = fixture(t);
  const path = join(root, 'sdk/ios/Sources/RelaySDK/Models.swift');
  writeFileSync(path, readFileSync(path, 'utf8').replace(/"version": \.string\("[^"]+"\)/, '"version": .string("invalid")'));
  assert.throws(() => checkRelease(root), /Models.swift/);
});
test('refuses a mismatched replay peer', t => {
  const root = fixture(t);
  const path = join(root, 'sdk/react-native-replay/package.json');
  const manifest = JSON.parse(readFileSync(path));
  manifest.peerDependencies['@feedbackrelay/react-native'] = 'invalid';
  writeFileSync(path, JSON.stringify(manifest));
  assert.throws(() => checkRelease(root), /matching React Native/);
});
test('output refuses checkout, ancestors, existing files and symlink aliases without deleting them', t => {
  const root = fixture(t);
  assert.throws(() => createOutputDirectory(join(root, 'output'), root), /outside/);
  assert.throws(() => createOutputDirectory(dirname(root), root), /outside/);
  const occupied = join(root, '../', `${root.split('/').at(-1)}-occupied`);
  mkdirSync(occupied);
  t.after(() => rmSync(occupied, { recursive: true, force: true }));
  writeFileSync(join(occupied, 'keep'), 'original');
  assert.throws(() => createOutputDirectory(occupied, root), /empty/);
  assert.equal(readFileSync(join(occupied, 'keep'), 'utf8'), 'original');
  const alias = join(occupied, 'alias');
  symlinkSync(root, alias);
  assert.throws(() => createOutputDirectory(join(alias, 'new'), root), /outside/);
});
