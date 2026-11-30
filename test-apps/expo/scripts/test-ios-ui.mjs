import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = await mkdtemp(resolve(tmpdir(), 'relay-expo-ui-'));
for (const path of ['RelaySwiftTest.xcodeproj', 'App.swift', 'Info.plist', 'Tests']) {
  await cp(resolve(root, '../ios', path), resolve(fixture, path), { recursive: true });
}
const project = resolve(fixture, 'RelaySwiftTest.xcodeproj/project.pbxproj');
await writeFile(project, (await readFile(project, 'utf8')).replace('relativePath = ../../sdk/ios;', `relativePath = "${resolve(root, '../../sdk/ios')}";`));
await writeFile(resolve(fixture, 'Tests/RelayTestAppUITests.swift'), await readFile(resolve(root, 'tests/RelayExpoUITests.swift')));
const result = spawnSync('xcodebuild', ['test', '-project', resolve(fixture, 'RelaySwiftTest.xcodeproj'), '-scheme', 'RelaySwiftTest',
  '-destination', process.env.RELAY_IOS_DESTINATION ?? 'platform=iOS Simulator,name=iPhone 17 Pro',
  '-derivedDataPath', resolve(fixture, 'build'), '-resultBundlePath', resolve(fixture, 'result.xcresult'),
  'CODE_SIGN_IDENTITY=-', '-jobs', '2', '-parallel-testing-enabled', 'NO', '-only-testing:RelayTestAppUITests/RelayExpoUITests'],
  { stdio: 'inherit', cwd: fixture });
process.exitCode = result.status ?? 1;
