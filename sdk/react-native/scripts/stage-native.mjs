import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destination = resolve(root, 'native');
// These are the only implementation sources. native/ is generated distribution material.
const ios = resolve(root, '../ios/Sources/FeedbackSDK');
const android = resolve(root, '../android/library/src/main');
await readdir(ios);
await readdir(android);
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
// RN uses UIKit and its own explicit window forwarding; standalone-only adapters stay in the Swift package.
const standaloneOnly = new Set(['SwiftUI.swift', 'FeedbackShakeWindow.swift']);
await cp(ios, resolve(destination, 'ios'), { recursive: true, filter: path => !standaloneOnly.has(basename(path)) });
await cp(android, resolve(destination, 'android'), { recursive: true });
for (const platform of ['ios', 'android']) {
  try { await cp(resolve(root, '..', platform, 'LICENSE'), resolve(destination, `${platform}-LICENSE`)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
console.error('Staged canonical Swift/Kotlin source inside the RN package.');
