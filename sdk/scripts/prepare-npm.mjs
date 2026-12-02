import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkRelease, createOutputDirectory, platforms, repositoryRoot } from './release-config.mjs';
import { checkNpmConsumers } from './check-npm-consumers.mjs';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  process.stdout.write('Usage: node sdk/scripts/prepare-npm.mjs OUTPUT_DIRECTORY\nInstalls, checks and packs all npm SDKs serially. Does not publish. Output must be empty and outside the checkout.\n');
} else {
  try {
    if (args.length !== 1) throw new Error('Provide exactly one output directory. Use --help for usage.');
    const { version, packages, nativeVersions } = checkRelease();
    const output = createOutputDirectory(args[0]);
    const npm = (command, cwd, capture = false) => execFileSync('npm', command, {
      cwd, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8',
    });
    const artifacts = [];
    for (const [index, platform] of platforms.entries()) {
      const cwd = join(repositoryRoot, 'sdk', platform);
      npm(['ci', '--no-audit', '--no-fund'], cwd);
      if (artifacts.length) {
        npm(['install', '--no-save', '--no-package-lock', '--ignore-scripts', '--no-audit', '--no-fund',
          ...artifacts.map(artifact => join(output, artifact.filename))], cwd);
        for (const artifact of artifacts) {
          const installed = join(cwd, 'node_modules', artifact.name);
          if (lstatSync(installed).isSymbolicLink() || JSON.parse(readFileSync(join(installed, 'package.json'))).version !== version) {
            throw new Error(`Install the prepared archive for ${artifact.name} before building ${platform}.`);
          }
        }
      }
      npm(['run', 'test', ...(platform === 'web' ? ['--', '--maxWorkers=2'] : [])], cwd);
      if (platform === 'web') {
        npm(['run', 'test:package'], cwd);
      } else {
        npm(['run', 'prepack'], cwd);
        npm(['run', 'codegen'], cwd);
      }
      const [packed] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', output], cwd, true));
      const manifest = packages[index];
      const filename = `feedbackrelay-${platform}-${version}.tgz`;
      if (packed.filename !== filename || packed.name !== manifest.name || packed.version !== version) throw new Error('Unexpected archive identity.');
      const paths = packed.files.map(file => file.path);
      for (const required of ['LICENSE', 'README.md', 'AGENTS.md', 'package.json']) {
        if (!paths.includes(required)) throw new Error(`${manifest.name} is missing ${required}.`);
      }
      if (paths.some(path => /(^|\/)(node_modules|tests?|example|Examples|scripts|build|generated)\/|\.map$|(^|\/)\.env/.test(path))) {
        throw new Error(`${manifest.name} contains development or environment files.`);
      }
      const tarball = join(output, filename);
      const unpack = path => execFileSync('tar', ['-xOf', tarball, `package/${path}`]);
      if (!unpack('LICENSE').equals(readFileSync(join(repositoryRoot, 'LICENSE')))) throw new Error('Archive license differs from the repository license.');
      const packedManifest = JSON.parse(unpack('package.json').toString('utf8'));
      if (JSON.stringify(packedManifest) !== JSON.stringify(manifest)) throw new Error('Packed manifest differs from the checked manifest.');
      if (platform === 'web') {
        if (!unpack('THIRD_PARTY_NOTICES').equals(readFileSync(join(cwd, 'THIRD_PARTY_NOTICES')))) throw new Error('Archive is missing renderer notices.');
      } else if (!paths.some(path => path.endsWith('PrivacyInfo.xcprivacy')) || !paths.includes('native/android/AndroidManifest.xml')) {
        throw new Error('Native archive is missing privacy or Android resources.');
      }
      if (platform !== 'web') {
        if (!paths.includes('lib/browser.mjs') || !paths.includes('lib/browser.d.mts') || !unpack('lib/browser.mjs').includes(Buffer.from('@feedbackrelay/web'))) {
          throw new Error(`${manifest.name} is missing its canonical browser entry.`);
        }
        if (paths.filter(path => /^lib\/.*\.js$/.test(path)).some(path => unpack(path).includes(Buffer.from('@feedbackrelay/web')))) {
          throw new Error(`${manifest.name} imports browser code from its native JavaScript graph.`);
        }
      }
      artifacts.push({ name: manifest.name, filename, sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex') });
    }
    checkNpmConsumers(artifacts.map(artifact => join(output, artifact.filename)));
    const git = args => execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' }).trim();
    const commit = git(['rev-parse', 'HEAD']);
    const dirty = git(['status', '--porcelain']) !== '';
    writeFileSync(join(output, 'release.json'), JSON.stringify({ version, nativeVersions, commit, dirty, packages: artifacts }, null, 2) + '\n');
    writeFileSync(join(output, 'SHA256SUMS'), artifacts.map(artifact => `${artifact.sha256}  ${artifact.filename}\n`).join(''));
    process.stdout.write(`Prepared ${artifacts.length} packages for ${version} in ${output}.${dirty ? ' Working-tree changes are included; use a clean version tag for publication.' : ''}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
