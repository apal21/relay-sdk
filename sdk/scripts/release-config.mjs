import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
export const platforms = ['web', 'react-native', 'react-native-replay'];

export function checkRelease(root = repositoryRoot) {
  const packages = platforms.map(platform => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'sdk', platform, 'package.json'), 'utf8'));
    if (manifest.name !== `@feedbackrelay/${platform}` || manifest.private || manifest.license !== 'Apache-2.0' ||
        manifest.publishConfig?.access !== 'public' || manifest.publishConfig?.registry !== 'https://registry.npmjs.org/' ||
        manifest.repository?.url !== 'git+https://github.com/apal21/relay-sdk.git' || manifest.repository.directory !== `sdk/${platform}`) {
      throw new Error(`Invalid distribution metadata for ${platform}.`);
    }
    return manifest;
  });
  const version = packages[0].version;
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || packages.some(manifest => manifest.version !== version)) {
    throw new Error('All SDK packages need the same stable semantic version.');
  }
  if (packages[2].peerDependencies?.['@feedbackrelay/react-native'] !== `^${version}`) {
    throw new Error('Replay must declare the matching React Native core version.');
  }
  const reportedVersions = [
    ['sdk/web/src/index.ts', /version:\s*"([^"]+)"/],
    ['sdk/web/src/types.ts', /version:\s*"([^"]+)"/],
    ['sdk/react-native/src/client.ts', /version:\s*'([^']+)'/],
    ['sdk/ios/Sources/RelaySDK/Models.swift', /"version":\s*\.string\("([^"]+)"\)/],
    ['sdk/android/library/src/main/java/app/feedbackrelay/sdk/RelayModels.kt', /val version: String = "([^"]+)"/],
    ['sdk/android/build.gradle.kts', /^version\s*=\s*"([^"]+)"/m],
  ];
  for (const [path, pattern] of reportedVersions) {
    if (readFileSync(resolve(root, path), 'utf8').match(pattern)?.[1] !== version) {
      throw new Error(`Update the SDK version in ${path} to ${version}.`);
    }
  }
  return { version, packages };
}

export function createOutputDirectory(destination, root = repositoryRoot) {
  if (!destination) throw new Error('Provide an empty output directory outside the checkout.');
  const output = resolve(destination);
  let ancestor = output;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const canonical = resolve(realpathSync(ancestor), relative(ancestor, output));
  const contains = (parent, child) => {
    const path = relative(parent, child);
    return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
  };
  const checkout = realpathSync(root);
  if ([output, canonical].some(path => contains(checkout, path) || contains(path, checkout))) {
    throw new Error('The output must be outside the checkout.');
  }
  if (existsSync(output) && (lstatSync(output).isSymbolicLink() || !lstatSync(output).isDirectory() || readdirSync(output).length)) {
    throw new Error('The output directory must be empty and cannot be a symbolic link.');
  }
  mkdirSync(output, { recursive: true });
  return output;
}
