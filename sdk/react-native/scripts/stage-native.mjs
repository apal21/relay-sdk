import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destination = resolve(root, 'native');
await rm(destination, { recursive: true, force: true });
const ios = resolve(root, '../ios/Sources/RelaySDK');
const android = resolve(root, '../android/library/src/main');
const java = resolve(destination, 'android/java/app/feedbackrelay/sdk');
await mkdir(resolve(destination, 'ios'), { recursive: true });
await mkdir(java, { recursive: true });
// RN owns JavaScript delivery; only canonical capture/diagnostics are shipped.
for (const file of ['JSONValue.swift', 'NativeSupport.swift', 'Capture.swift', 'Diagnostics.swift']) {
  await copyFile(resolve(ios, file), resolve(destination, 'ios', file));
}
await cp(resolve(ios, 'Resources'), resolve(destination, 'ios/Resources'), { recursive: true });
for (const file of ['RelayNativeSupport.kt', 'ScreenshotCapturer.kt', 'AndroidDiagnostics.kt', 'RelayNativeModels.kt']) {
  await copyFile(resolve(android, 'java/app/feedbackrelay/sdk', file), resolve(java, file));
}
await copyFile(resolve(android, 'AndroidManifest.xml'), resolve(destination, 'android/AndroidManifest.xml'));
