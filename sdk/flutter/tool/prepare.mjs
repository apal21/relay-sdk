import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const sdk = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const core = resolve(sdk, 'flutter');
const replay = resolve(sdk, 'flutter-replay');

async function stage(source, destination, files) {
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  for (const file of files) await copyFile(resolve(source, file), resolve(destination, file));
}

const native = resolve(sdk, 'ios/Sources/RelaySDK');
await stage(native, resolve(core, 'ios/feedbackrelay/Sources/feedbackrelay/Native'), [
  'JSONValue.swift', 'NativeSupport.swift', 'Capture.swift', 'Diagnostics.swift',
]);
await cp(resolve(native, 'Resources'), resolve(core, 'ios/feedbackrelay/Sources/feedbackrelay/Native/Resources'), { recursive: true });
await stage(resolve(sdk, 'ios/Sources/RelayReplay'), resolve(replay, 'ios/feedbackrelay_replay/Sources/feedbackrelay_replay/Native'), ['VideoRecorder.swift']);
await cp(resolve(sdk, 'ios/Sources/RelayReplay/Resources'), resolve(replay, 'ios/feedbackrelay_replay/Sources/feedbackrelay_replay/Native/Resources'), { recursive: true });

await stage(resolve(sdk, 'android/library/src/main/java/app/feedbackrelay/sdk'),
  resolve(core, 'android/src/main/kotlin/app/feedbackrelay/sdk'), [
    'RelayNativeSupport.kt', 'ScreenshotCapturer.kt', 'AndroidDiagnostics.kt', 'RelayNativeModels.kt',
  ]);
await stage(resolve(sdk, 'android/replay/src/main/java/app/feedbackrelay/replay'),
  resolve(replay, 'android/src/main/kotlin/app/feedbackrelay/replay'), [
    'RelayReplayCapture.kt', 'ReplayEncoder.kt', 'ReplayBuffer.kt',
  ]);
await stage(resolve(sdk, 'android/library/src/main/java/app/feedbackrelay/sdk'),
  resolve(replay, 'android/src/main/kotlin/app/feedbackrelay/sdk'), ['RelayReplayProvider.kt']);

// This override is local development configuration, never a published dependency.
await writeFile(resolve(replay, 'pubspec_overrides.yaml'), 'dependency_overrides:\n  feedbackrelay:\n    path: ../flutter\n');
const require = createRequire(resolve(sdk, 'web/package.json'));
let build;
try { ({ build } = require('esbuild')); }
catch { throw new Error('Run npm ci in sdk/web before preparing Flutter packages.'); }
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  '--noEmit', '--strict', '--exactOptionalPropertyTypes', '--noUncheckedIndexedAccess',
  '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
  '--lib', 'DOM,DOM.Iterable,ES2022', resolve(replay, 'tool/replay_web.ts'),
], { stdio: 'inherit' });
await build({
  entryPoints: [resolve(replay, 'tool/replay_web.ts')],
  outfile: resolve(replay, 'assets/relay_replay.js'),
  bundle: true, format: 'iife', globalName: 'RelayFlutterReplay',
  // A timed-out script can execute late. Preserve the first helper's live registry.
  banner: { js: '(() => {' },
  footer: { js: 'globalThis.RelayFlutterReplay ??= RelayFlutterReplay; })();' },
  platform: 'browser', target: 'es2022', minify: true, legalComments: 'none',
});
process.stdout.write('Prepared self-contained Flutter core and replay packages.\n');
