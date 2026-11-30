import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { exportSwiftPackage } from './export-package.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'relay-swift-export-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'checkout/sdk/ios');
  const files = ['Package.swift', 'README.md', 'AGENTS.md', 'LICENSE', 'Sources/RelaySDK/RelayClient.swift', 'Sources/RelaySDK/Resources/PrivacyInfo.xcprivacy', 'Sources/RelayReplay/VideoRecorder.swift', 'Sources/RelayReplay/Resources/PrivacyInfo.xcprivacy', 'Tests/RelaySDKTests/RelaySDKTests.swift'];
  for (const path of files) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), path);
  }
  return { root, source, output: join(root, 'export'), files };
}

test('exports only the package roots, preserving sources, tests, privacy resources and legal text', t => {
  const { source, output, files } = fixture(t);
  for (const path of ['.env', '.git/config', '.build/output', 'Examples/App.swift', 'scripts/internal.mjs']) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), 'excluded');
  }
  assert.equal(exportSwiftPackage(output, source), files.length);
  assert.deepEqual(readdirSync(output).sort(), ['AGENTS.md', 'LICENSE', 'Package.swift', 'README.md', 'Sources', 'Tests']);
  for (const path of files) assert.equal(readFileSync(join(output, path), 'utf8'), path);
});

test('accepts an existing empty directory but never replaces its later contents', t => {
  const { source, output } = fixture(t);
  mkdirSync(output);
  exportSwiftPackage(output, source);
  writeFileSync(join(output, 'keep.txt'), 'keep');
  assert.throws(() => exportSwiftPackage(output, source), /must be empty/);
  assert.equal(readFileSync(join(output, 'keep.txt'), 'utf8'), 'keep');
});

test('refuses checkout, descendant and ancestor outputs', t => {
  const { root, source } = fixture(t);
  for (const output of [join(root, 'checkout'), join(source, 'distribution'), root]) {
    assert.throws(() => exportSwiftPackage(output, source), /outside the source checkout/);
  }
});

test('refuses symbolic links and aliases back into the checkout', t => {
  const { root, source, output } = fixture(t);
  symlinkSync(source, join(root, 'alias'), 'dir');
  assert.throws(() => exportSwiftPackage(join(root, 'alias/export'), source), /outside the source checkout/);
  symlinkSync(join(source, 'README.md'), join(source, 'Sources/link.swift'));
  assert.throws(() => exportSwiftPackage(output, source), /Source symbolic links/);
  assert.throws(() => readdirSync(output), { code: 'ENOENT' });
});

test('fails before creating output when a required package entry is missing', t => {
  const { source, output } = fixture(t);
  rmSync(join(source, 'LICENSE'));
  assert.throws(() => exportSwiftPackage(output, source), { code: 'ENOENT' });
  assert.throws(() => readdirSync(output), { code: 'ENOENT' });
});

test('refuses unexpected files inside package source directories', t => {
  const { source, output } = fixture(t);
  writeFileSync(join(source, 'Sources/.env'), 'not for distribution');
  assert.throws(() => exportSwiftPackage(output, source), /Unexpected package file/);
  assert.throws(() => readdirSync(output), { code: 'ENOENT' });
});

test('ignores Finder metadata without removing source files', t => {
  const { source, output, files } = fixture(t);
  for (const path of ['Sources/.DS_Store', 'Sources/RelaySDK/.DS_Store', 'Tests/.DS_Store']) {
    writeFileSync(join(source, path), 'Finder metadata');
  }
  assert.equal(exportSwiftPackage(output, source), files.length);
  for (const path of ['Sources/.DS_Store', 'Sources/RelaySDK/.DS_Store', 'Tests/.DS_Store']) {
    assert.equal(readFileSync(join(source, path), 'utf8'), 'Finder metadata');
    assert.throws(() => readFileSync(join(output, path)), { code: 'ENOENT' });
  }
});
