import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const host = resolve(root, 'android');
const app = 'app.feedbackrelay.test.expo';
const runner = 'app.feedbackrelay.test.expo.ui.RelayExpoInstrumentation';
const { version: expectedSdkVersion } = JSON.parse(await readFile(resolve(root, 'node_modules/@feedbackrelay/react-native/package.json'), 'utf8'));
if (typeof expectedSdkVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(expectedSdkVersion)) throw new Error('Invalid installed Relay SDK version. Reinstall the SDK package.');
const args = process.argv.slice(2);
if (args.length > 1 || args.length === 1 && !['--replay', '--transport'].includes(args[0])) throw new Error('Use no arguments for all checks, --replay for two replay/lifecycle groups, or --transport for three upload groups.');
const replayOnly = args[0] === '--replay';
const transportOnly = args[0] === '--transport';
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = sdk ? resolve(sdk, 'platform-tools', 'adb') : 'adb';
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { cwd: host, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 60_000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status}).\n${result.stdout ?? ''}${result.stderr ?? ''}`);
  return result.stdout;
};

await access(resolve(host, 'gradle/wrapper/gradle-wrapper.jar')).catch(() => {
  throw new Error('Run npm run prebuild, then npm run android before running the Android UI tests.');
});
const devices = run(adb, ['devices']).split('\n').map(line => line.trim().split(/\s+/)).filter(parts => parts[1] === 'device').map(parts => parts[0]);
const serial = process.env.RELAY_ANDROID_SERIAL ?? (devices.length === 1 ? devices[0] : undefined);
if (!serial || !devices.includes(serial)) throw new Error('Connect one Android device, or set RELAY_ANDROID_SERIAL to a connected device ID. The runner does not start an emulator.');
await fetch('http://127.0.0.1:8787/_test/submissions', { signal: AbortSignal.timeout(3000) }).then(async response => {
  if (!response.ok) throw new Error(`Test server returned ${response.status}.`);
  if (transportOnly && (await response.json()).storageOrigin !== 'http://127.0.0.1:8788') throw new Error('Transport checks require RELAY_TEST_STORAGE_PORT=8788 on the separate server.');
}).catch(error => { throw new Error(`Start the separate test server on port 8787 first. ${error.message}`); });
if (transportOnly) {
  const reset = await fetch('http://127.0.0.1:8787/_test/reset', { method: 'POST', headers: { 'X-Relay-Key': 'pk_local_test' }, signal: AbortSignal.timeout(3000) });
  if (!reset.ok) throw new Error(`Could not reset the separate fixture (${reset.status}).`);
}
await fetch('http://127.0.0.1:8081/status', { signal: AbortSignal.timeout(3000) }).then(async response => {
  if (!response.ok || !(await response.text()).includes('packager-status:running')) throw new Error('Metro is not ready.');
}).catch(error => { throw new Error(`Start npm run start on port 8081 first. ${error.message}`); });

const fixture = await mkdtemp(resolve(tmpdir(), 'relay-expo-android-ui-'));
try {
  const init = resolve(fixture, 'tests.gradle');
  await writeFile(init, `
def relayHost = new File(System.getProperty('relay.tests.host')).canonicalFile
gradle.beforeProject { project ->
    if (project.rootDir.canonicalFile == relayHost && project.path == ':app') project.pluginManager.withPlugin('com.android.application') {
        def android = project.extensions.getByName('android')
        android.defaultConfig.testInstrumentationRunner = '${runner}'
        android.sourceSets.getByName('androidTest').java.setSrcDirs([new File(System.getProperty('relay.tests.sources'))])
    }
}
`);
  const java = process.env.JAVA_HOME ? resolve(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  run(java, ['-classpath', resolve(host, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain',
    '--max-workers=2', '--no-daemon', '--no-parallel', '--init-script', init,
    `-Drelay.tests.host=${host}`, `-Drelay.tests.sources=${resolve(root, 'tests/android')}`,
    '-PreactNativeArchitectures=arm64-v8a', ':app:assembleDebugAndroidTest'], { stdio: 'inherit', timeout: 15 * 60_000, env: { ...process.env, CMAKE_BUILD_PARALLEL_LEVEL: '2' } });
  const apkDirectory = resolve(host, 'app/build/outputs/apk/androidTest/debug');
  const metadata = JSON.parse(await readFile(resolve(apkDirectory, 'output-metadata.json'), 'utf8'));
  if (metadata.elements.length !== 1 || !/^[\w.-]+\.apk$/.test(metadata.elements[0].outputFile)) throw new Error('Expected one Android test APK.');
  const device = (args, options) => run(adb, ['-s', serial, ...args], options);
  device(['reverse', 'tcp:8081', 'tcp:8081']);
  device(['reverse', 'tcp:8787', 'tcp:8787']);
  if (transportOnly) device(['reverse', 'tcp:8788', 'tcp:8788']);
  device(['shell', 'am', 'force-stop', app]);
  device(['install', '--no-streaming', '-r', '-t', resolve(apkDirectory, metadata.elements[0].outputFile)], { timeout: 120_000 });
  const started = device(['shell', 'date', '+%m-%dT%H:%M:%S.000']).trim().replace('T', ' ');
  const output = device(['shell', 'am', 'instrument', '-r', '-w', '-e', 'expectedSdkVersion', expectedSdkVersion, ...(replayOnly || transportOnly ? ['-e', 'relayCase', transportOnly ? 'transport' : 'replay'] : []), `${app}.test/${runner}`], { timeout: 8 * 60_000 });
  process.stdout.write(output);
  const pid = output.match(/^INSTRUMENTATION_(?:STATUS|RESULT): relayProcessId=(\d+)\s*$/m)?.[1];
  if (!pid) throw new Error('Android instrumentation exited before returning its process ID. The UI scenarios did not finish. See the device output above.');
  {
    const failures = device(['logcat', '-d', '-v', 'threadtime', '-T', started]).split('\n').filter(line => {
      const entry = line.match(/^\d\d-\d\d\s+[\d:.]+\s+(\d+)\s+\d+\s+[VDIWEF]\s+(.+)$/);
      return entry?.[1] === pid && /(?:shared object.*released|FATAL EXCEPTION|ReactNativeJS.*(?:TypeError|ReferenceError|\[runtime not ready\]))/i.test(entry[2]);
    });
    if (failures.length) throw new Error(`Android reported a runtime failure during UI tests:\n${failures.join('\n')}`);
  }
  if (!new RegExp(`^INSTRUMENTATION_RESULT: relayTestsPassed=${transportOnly ? 3 : replayOnly ? 2 : 7}\\s*$`, 'm').test(output) || !/^INSTRUMENTATION_CODE: -1\s*$/m.test(output)) {
    throw new Error('Android UI tests did not finish successfully. See the instrumentation results above.');
  }
} finally { await rm(fixture, { recursive: true, force: true }); }
