import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = await mkdtemp(resolve(tmpdir(), 'relay-rn-bridge-tests-'));
// Reuse the canonical UIKit test host in an isolated copy; no native SDK files are edited.
for (const path of ['Package.swift', 'Sources', 'Examples']) {
  await cp(resolve(root, '../ios', path), resolve(fixture, path), { recursive: true });
}
await cp(resolve(root, 'ios/RelaySDKBridge.swift'), resolve(fixture, 'Sources/RelaySDK/RelaySDKBridge.swift'));
await mkdir(resolve(fixture, 'Tests/RelaySDKTests'), { recursive: true });
await writeFile(resolve(fixture, 'Tests/RelaySDKTests/RelaySDKTests.swift'), await readFile(resolve(root, 'test/ios/RelayBridgeTests.swift')));
console.error(`Isolated iOS bridge test fixture: ${fixture}`);
const result = spawnSync('xcodebuild', [
  'test', '-project', resolve(fixture, 'Examples/RelayExample/RelayExample.xcodeproj'),
  '-scheme', 'RelayExample', '-destination', process.env.RELAY_IOS_DESTINATION ?? 'platform=iOS Simulator,name=iPhone 17 Pro',
  '-derivedDataPath', resolve(fixture, 'build'), '-resultBundlePath', resolve(fixture, 'result.xcresult'),
  'CODE_SIGN_IDENTITY=-', '-jobs', '2', '-parallel-testing-enabled', 'NO',
  '-only-testing:RelaySDKTests/RelayBridgeTests',
], { stdio: 'inherit', cwd: fixture });
process.exitCode = result.status ?? 1;
