import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = await mkdtemp(resolve(tmpdir(), 'feedback-rn-bridge-tests-'));
// Reuse the canonical UIKit test host in an isolated copy; no native SDK files are edited.
for (const path of ['Package.swift', 'Sources', 'Examples']) {
  await cp(resolve(root, '../ios', path), resolve(fixture, path), { recursive: true });
}
await cp(resolve(root, 'ios/FeedbackSDKBridge.swift'), resolve(fixture, 'Sources/FeedbackSDK/FeedbackSDKBridge.swift'));
await mkdir(resolve(fixture, 'Tests/FeedbackSDKTests'), { recursive: true });
await writeFile(resolve(fixture, 'Tests/FeedbackSDKTests/FeedbackSDKTests.swift'), await readFile(resolve(root, 'test/ios/FeedbackBridgeTests.swift')));
console.error(`Isolated iOS bridge test fixture: ${fixture}`);
const result = spawnSync('xcodebuild', [
  'test', '-project', resolve(fixture, 'Examples/FeedbackExample/FeedbackExample.xcodeproj'),
  '-scheme', 'FeedbackExample', '-destination', process.env.FEEDBACK_IOS_DESTINATION ?? 'platform=iOS Simulator,name=iPhone 17 Pro',
  '-derivedDataPath', resolve(fixture, 'build'), '-resultBundlePath', resolve(fixture, 'result.xcresult'),
  'CODE_SIGNING_ALLOWED=NO', '-only-testing:FeedbackSDKTests/FeedbackBridgeTests',
], { stdio: 'inherit', cwd: fixture });
process.exitCode = result.status ?? 1;
