import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2];
const app = target === 'web' ? 'web' : target === 'react-native' ? 'expo' : undefined;
if (!app) throw new Error('Choose web or react-native.');

function npm(args, cwd) {
  const cli = process.env.npm_execpath;
  const result = cli
    ? spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const archives = [];
// Expo uses the native package on phones and the web package in its .web files.
for (const platform of target === 'react-native' ? ['react-native', 'react-native-replay', 'web'] : ['web']) {
  const sdk = resolve(root, '../sdk', platform);
  if (!existsSync(resolve(sdk, 'node_modules/.bin/tsc'))) npm(['ci', '--no-audit', '--no-fund'], sdk);
  npm(['pack'], sdk);
  const { name, version } = JSON.parse(readFileSync(resolve(sdk, 'package.json'), 'utf8'));
  archives.push(resolve(sdk, `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`));
}
// Explicitly reinstall archives so SDK changes refresh the app's lockfile.
npm(['install', '--no-audit', '--no-fund', ...archives], resolve(root, app));
