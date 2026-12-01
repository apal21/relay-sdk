import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = 'app.feedbackrelay.testapp.android';
const runner = `${app}.ui.RelayNativeInstrumentation`;
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = sdk ? resolve(sdk, 'platform-tools', 'adb') : 'adb';
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 60_000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status}).\n${result.stdout ?? ''}${result.stderr ?? ''}`);
  return result.stdout;
};
if (process.argv.length > 2) throw new Error('Usage: node scripts/test-ui.mjs. Start one Android device and install this test app first.');
await access(resolve(root, 'gradle/wrapper/gradle-wrapper.jar'));
const devices = run(adb, ['devices']).split('\n').map(line => line.trim().split(/\s+/)).filter(parts => parts[1] === 'device').map(parts => parts[0]);
const serial = process.env.RELAY_ANDROID_SERIAL ?? process.env.ANDROID_SERIAL ?? (devices.length === 1 ? devices[0] : undefined);
if (!serial || !devices.includes(serial)) throw new Error('Connect one Android device, or set RELAY_ANDROID_SERIAL to its device ID. This runner never starts an emulator.');
await fetch('http://127.0.0.1:8787/health', { signal: AbortSignal.timeout(3000) }).then(response => {
  if (!response.ok) throw new Error(`Test server returned ${response.status}.`);
}).catch(error => { throw new Error(`Start the separate test server on port 8787 first. ${error.message}`); });

const fixture = await mkdtemp(resolve(tmpdir(), 'relay-native-android-ui-'));
try {
  const init = resolve(fixture, 'tests.gradle');
  await writeFile(init, `
def relayHost = new File(System.getProperty('relay.tests.host')).canonicalFile
gradle.beforeProject { project ->
    if (project.rootDir.canonicalFile == relayHost && project.path == ':app') project.pluginManager.withPlugin('com.android.application') {
        project.extensions.getByName('android').defaultConfig.testInstrumentationRunner = '${runner}'
    }
}
`);
  const java = process.env.JAVA_HOME ? resolve(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  run(java, ['-classpath', resolve(root, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain',
    '--max-workers=2', '--no-daemon', '--no-parallel', '--init-script', init, `-Drelay.tests.host=${root}`,
    ':app:assembleDebugAndroidTest'], { stdio: 'inherit', timeout: 15 * 60_000 });
  const apkDirectory = resolve(root, 'app/build/outputs/apk/androidTest/debug');
  const metadata = JSON.parse(await readFile(resolve(apkDirectory, 'output-metadata.json'), 'utf8'));
  if (metadata.elements.length !== 1 || !/^[\w.-]+\.apk$/.test(metadata.elements[0].outputFile)) throw new Error('Expected one native Android test APK.');
  const device = (args, options) => run(adb, ['-s', serial, ...args], options);
  device(['reverse', 'tcp:8787', 'tcp:8787']);
  device(['shell', 'am', 'force-stop', app]);
  device(['install', '--no-streaming', '-r', '-t', resolve(apkDirectory, metadata.elements[0].outputFile)], { timeout: 120_000 });
  const started = device(['shell', 'date', '+%m-%dT%H:%M:%S.000']).trim().replace('T', ' ');
  const output = device(['shell', 'am', 'instrument', '-r', '-w', `${app}.test/${runner}`], { timeout: 8 * 60_000 });
  process.stdout.write(output);
  const pid = output.match(/^INSTRUMENTATION_(?:STATUS|RESULT): relayProcessId=(\d+)\s*$/m)?.[1];
  if (!pid) throw new Error('Instrumentation exited before identifying its process. No complete UI result is available.');
  const failures = device(['logcat', '-d', '-v', 'threadtime', '-T', started]).split('\n').filter(line => {
    const entry = line.match(/^\d\d-\d\d\s+[\d:.]+\s+(\d+)\s+\d+\s+[VDIWEF]\s+(.+)$/);
    return entry?.[1] === pid && /FATAL EXCEPTION|Fatal signal|shared object.*released/i.test(entry[2]);
  });
  if (failures.length) throw new Error(`Android reported a runtime failure:\n${failures.join('\n')}`);
  if (!/^INSTRUMENTATION_RESULT: relayTestsPassed=7\s*$/m.test(output) || !/^INSTRUMENTATION_CODE: -1\s*$/m.test(output)) {
    throw new Error('Native Android UI tests did not pass all seven groups. See the results above.');
  }
} finally { await rm(fixture, { recursive: true, force: true }); }
