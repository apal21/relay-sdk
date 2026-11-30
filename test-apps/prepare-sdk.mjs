import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
const [target, ...flags] = process.argv.slice(2);
const app = target === 'web' ? 'web' : target === 'react-native' ? 'expo' : undefined;
if (!app || flags.length > 1 || (flags.length === 1 && flags[0] !== '--local')) {
  throw new Error('Usage: node test-apps/prepare-sdk.mjs web|react-native [--local]');
}
const local = flags[0] === '--local';
const platforms = target === 'react-native' ? ['react-native', 'react-native-replay', 'web'] : ['web'];

function npm(args, cwd) {
  const cli = process.env.npm_execpath;
  const result = cli
    ? spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (local) {
  const archives = [];
  for (const platform of platforms) {
    const sdk = resolve(root, '../sdk', platform);
    if (!existsSync(resolve(sdk, 'node_modules/.bin/tsc'))) npm(['ci', '--no-audit', '--no-fund'], sdk);
    npm(['pack'], sdk);
    const { name, version } = JSON.parse(readFileSync(resolve(sdk, 'package.json'), 'utf8'));
    archives.push(resolve(sdk, `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`));
  }
  npm(['install', '--no-save', '--no-audit', '--no-fund', ...archives], resolve(root, app));
} else {
  npm(['install', '--save-exact', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org',
    ...platforms.map(platform => `@feedbackrelay/${platform}@0.1.1`)], resolve(root, app));
}
