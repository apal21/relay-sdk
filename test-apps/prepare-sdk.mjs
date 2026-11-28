import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2];
const app = { web: 'web', 'react-native': 'expo' }[target];
if (!app) throw new Error('Choose web or react-native.');
const sdk = resolve(root, '../sdk', target);

function npm(args, cwd) {
  const cli = process.env.npm_execpath;
  const result = cli
    ? spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!existsSync(resolve(sdk, 'node_modules/.bin/tsc'))) {
  npm(['ci', '--no-audit', '--no-fund'], sdk);
}
npm(['pack'], sdk);
const { name, version } = JSON.parse(readFileSync(resolve(sdk, 'package.json'), 'utf8'));
const tarball = `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;
// Explicitly reinstall the tarball so SDK changes refresh the app's lockfile.
npm(['install', '--no-audit', '--no-fund', resolve(sdk, tarball)], resolve(root, app));
