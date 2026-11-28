import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reactNative = dirname(require.resolve('react-native/package.json'));
const result = spawnSync(process.execPath, [resolve(reactNative, 'scripts/generate-codegen-artifacts.js'), '--path', root, '--outputPath', resolve(root, 'generated'), '--targetPlatform', 'all'], { stdio: 'inherit', cwd: root });
process.exitCode = result.status ?? 1;
