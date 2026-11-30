import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let destination = process.env.RELAY_IOS_DESTINATION;
if (!destination) {
  const result = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Could not list iOS simulators. Check Xcode or set RELAY_IOS_DESTINATION.');
  const phones = Object.values(JSON.parse(result.stdout).devices).flat().filter(device => device.name.startsWith('iPhone'));
  const device = phones.find(device => device.state === 'Booted') ?? phones.find(device => device.name === 'iPhone 17 Pro') ?? phones[0];
  if (!device) throw new Error('Install an iPhone simulator runtime in Xcode or set RELAY_IOS_DESTINATION.');
  destination = `platform=iOS Simulator,id=${device.udid}`;
}
const fixture = await mkdtemp(resolve(tmpdir(), 'relay-expo-ui-'));
for (const path of ['RelaySwiftTest.xcodeproj', 'App.swift', 'Info.plist', 'Tests']) {
  await cp(resolve(root, '../ios', path), resolve(fixture, path), { recursive: true });
}
const project = resolve(fixture, 'RelaySwiftTest.xcodeproj/project.pbxproj');
await writeFile(project, (await readFile(project, 'utf8')).replace('relativePath = ../../sdk/ios;', `relativePath = "${resolve(root, '../../sdk/ios')}";`));
await writeFile(resolve(fixture, 'Tests/RelayTestAppUITests.swift'), await readFile(resolve(root, 'tests/RelayExpoUITests.swift')));
const result = spawnSync('xcodebuild', ['test', '-project', resolve(fixture, 'RelaySwiftTest.xcodeproj'), '-scheme', 'RelaySwiftTest',
  '-destination', destination,
  '-derivedDataPath', resolve(fixture, 'build'), '-resultBundlePath', resolve(fixture, 'result.xcresult'),
  'CODE_SIGN_IDENTITY=-', '-jobs', '2', '-parallel-testing-enabled', 'NO', '-only-testing:RelayTestAppUITests/RelayExpoUITests'],
  { stdio: 'inherit', cwd: fixture });
process.exitCode = result.status ?? 1;
