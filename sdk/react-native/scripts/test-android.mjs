import { access, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const [hostArgument, ...arguments_] = process.argv.slice(2);
if (!hostArgument) throw new Error('Usage: npm run test:android -- /path/to/host/android [:library-module] [Gradle arguments, such as --offline]');
const modulePath = arguments_[0]?.startsWith(':') ? arguments_.shift() : ':feedbackrelay_react-native';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let host;
try { host = await realpath(resolve(hostArgument)); await access(resolve(host, 'gradle/wrapper/gradle-wrapper.jar')); }
catch { throw new Error(`Expected an Android host with gradle/wrapper/gradle-wrapper.jar at ${resolve(hostArgument)}. Generate the native host first.`); }
const fixture = await mkdtemp(resolve(tmpdir(), 'relay-rn-android-tests-'));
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
  const java = process.env.JAVA_HOME ? resolve(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  console.error(`Running native content-URI checks in ${host} (${modulePath}).`);
  const result = spawnSync(java, [
    '-classpath', resolve(host, 'gradle/wrapper/gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain',
    ...arguments_, '--max-workers=2', '--no-daemon', '--no-parallel', '--init-script', init,
    `-Drelay.tests.module=${modulePath}`, `-Drelay.tests.fixtures=${resolve(root, 'android/src/androidTest')}`, `-Drelay.tests.host=${host}`,
    `${modulePath}:connectedDebugAndroidTest`,
  ], { stdio: 'inherit', cwd: host });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally { await rm(fixture, { recursive: true, force: true }); }
