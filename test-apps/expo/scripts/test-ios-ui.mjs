import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version: expectedSDKVersion } = JSON.parse(await readFile(resolve(root, 'node_modules/@feedbackrelay/react-native/package.json'), 'utf8'));
if (typeof expectedSDKVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(expectedSDKVersion)) throw new Error('Invalid installed Relay SDK version. Reinstall the SDK package.');
const suite = await readFile(resolve(root, 'tests/RelayExpoUITests.swift'), 'utf8');
const versionMarker = '__RELAY_SDK_VERSION__';
if (suite.split(versionMarker).length !== 2) throw new Error('Expected one installed SDK version marker in the iOS test suite.');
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
await writeFile(resolve(fixture, 'Tests/RelayTestAppUITests.swift'), suite.replace(versionMarker, expectedSDKVersion));
const result = spawnSync('xcodebuild', ['test', '-project', resolve(fixture, 'RelaySwiftTest.xcodeproj'), '-scheme', 'RelaySwiftTest',
  '-destination', destination,
  '-derivedDataPath', resolve(fixture, 'build'), '-resultBundlePath', resolve(fixture, 'result.xcresult'),
  'CODE_SIGN_IDENTITY=-', '-jobs', '2', '-parallel-testing-enabled', 'NO', '-only-testing:RelayTestAppUITests/RelayExpoUITests'],
  { stdio: 'inherit', cwd: fixture });
process.exitCode = result.status ?? 1;
