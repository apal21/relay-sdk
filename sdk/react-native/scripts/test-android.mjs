import { access, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { startHarness } from '../test/native-http-server.mjs';

const [hostArgument, ...arguments_] = process.argv.slice(2);
if (!hostArgument) throw new Error('Usage: npm run test:android -- /path/to/host/android [:library-module] [Gradle arguments, such as --offline]');
const modulePath = arguments_[0]?.startsWith(':') ? arguments_.shift() : ':feedbackrelay_react-native';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let host;
try { host = await realpath(resolve(hostArgument)); await access(resolve(host, 'gradle/wrapper/gradle-wrapper.jar')); }
catch { throw new Error(`Expected an Android host with gradle/wrapper/gradle-wrapper.jar at ${resolve(hostArgument)}. Generate the native host first.`); }
const fixture = await mkdtemp(resolve(tmpdir(), 'relay-rn-android-tests-'));
const android = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = android ? resolve(android, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb') : 'adb';
const serial = process.env.ANDROID_SERIAL ? ['-s', process.env.ANDROID_SERIAL] : [];
const reverse = [];
let harness;
const adbCommand = args => {
  const result = spawnSync(adb, [...serial, ...args], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 15_000 });
  if (result.error || result.status !== 0) throw new Error(`adb ${args[0]} failed; select one emulator with ANDROID_SERIAL and check the Android SDK path.`);
};
try {
  const init = resolve(fixture, 'fixtures.gradle');
  await writeFile(init, `
def relayModule = System.getProperty('relay.tests.module')
def relayFixtures = new File(System.getProperty('relay.tests.fixtures'))
def relayHost = new File(System.getProperty('relay.tests.host')).canonicalFile
gradle.beforeProject { project ->
    if (project.rootDir.canonicalFile == relayHost && project.path == relayModule) project.pluginManager.withPlugin('com.android.library') {
        def tests = project.extensions.getByName('android').sourceSets.getByName('androidTest')
        tests.java.setSrcDirs([new File(relayFixtures, 'java')])
        tests.manifest.srcFile(new File(relayFixtures, 'AndroidManifest.xml'))
    }
}
gradle.projectsEvaluated {
    if (gradle.rootProject.projectDir.canonicalFile == relayHost && gradle.rootProject.findProject(relayModule) == null) throw new GradleException('Host does not include the Relay library module ' + relayModule)
}
`);
  harness = await startHarness();
  for (const port of [harness.httpPort, harness.tlsPort]) {
    adbCommand(['reverse', `tcp:${port}`, `tcp:${port}`]); reverse.push(port);
  }
  const java = process.env.JAVA_HOME ? resolve(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  process.stderr.write(`Running content-URI and HTTP/1 + HTTP/2 transport checks in ${host} (${modulePath}).\n`);
  // Keep Node's event loop running: the in-process harness serves the instrumented app.
  const status = await new Promise((resolveExit, reject) => {
    const child = spawn(java, [
      '-classpath', resolve(host, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain',
      ...arguments_, '--max-workers=2', '--no-daemon', '--no-parallel', '--init-script', init,
      `-Drelay.tests.module=${modulePath}`, `-Drelay.tests.fixtures=${resolve(root, 'android/src/androidTest')}`, `-Drelay.tests.host=${host}`,
      `-Pandroid.testInstrumentationRunnerArguments.relayTlsPort=${harness.tlsPort}`,
      `-Pandroid.testInstrumentationRunnerArguments.relayProxyPort=${harness.httpPort}`,
      `-Pandroid.testInstrumentationRunnerArguments.relayCertificate=${Buffer.from(harness.certificate).toString('base64')}`,
      `${modulePath}:connectedDebugAndroidTest`,
    ], { stdio: 'inherit', cwd: host });
    const stop = signal => { child.kill(signal); };
    const interrupt = () => stop('SIGINT'); const terminate = () => stop('SIGTERM');
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
    const cleanup = () => { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('exit', code => { cleanup(); resolveExit(code ?? 1); });
  });
  process.exitCode = status;
} finally {
  for (const port of reverse) { try { adbCommand(['reverse', '--remove', `tcp:${port}`]); } catch {} }
  if (harness) await harness.close();
  await rm(fixture, { recursive: true, force: true });
}
