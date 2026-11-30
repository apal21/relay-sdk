import { createRequire } from 'node:module';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reactNative = dirname(require.resolve('react-native/package.json'));
const codegen = dirname(require.resolve('@react-native/codegen/package.json'));
const { codegenConfig: config } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const generated = resolve(root, 'generated');

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', cwd: root });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Generate library bindings directly; app providers/podspecs need an app project.
await rm(generated, { recursive: true, force: true });
for (const platform of ['ios', 'android']) {
  const output = resolve(generated, platform);
  await mkdir(output, { recursive: true });
  const schema = resolve(output, 'schema.json');
  run(resolve(codegen, 'lib/cli/combine/combine-js-to-schema-cli.js'), [
    '--platform', platform, '--libraryName', config.name, schema, resolve(root, config.jsSrcsDir),
  ]);
  run(resolve(reactNative, 'scripts/generate-specs-cli.js'), [
    '--platform', platform, '--schemaPath', schema, '--outputDir', output,
    '--libraryName', config.name, '--libraryType', config.type,
    '--javaPackageName', config.android.javaPackageName,
  ]);
  console.log(`Generated ${platform} bindings for ${config.name}.`);
}
