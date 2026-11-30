import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const entries = ['Package.swift', 'Sources', 'Tests', 'README.md', 'AGENTS.md', 'LICENSE'];
const contains = (parent, child) => {
  const path = relative(parent, child);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
};

export function exportSwiftPackage(destination, source = sourceRoot) {
  if (!destination) throw new Error('Provide an empty output directory outside the source checkout.');
  const checkout = realpathSync(resolve(source, '../..'));
  const output = resolve(destination);
  let ancestor = output;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const canonical = resolve(realpathSync(ancestor), relative(ancestor, output));
  if ([output, canonical].some(path => contains(checkout, path) || contains(path, checkout))) {
    throw new Error('The output must be outside the source checkout.');
  }
  if (existsSync(output) && (lstatSync(output).isSymbolicLink() || !lstatSync(output).isDirectory() || readdirSync(output).length)) {
    throw new Error('The output directory must be empty and must not be a symbolic link.');
  }

  const files = [];
  function collect(path) {
    const full = resolve(source, path);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`Source symbolic links are not supported: ${path}`);
    if (stat.isDirectory()) {
      for (const child of readdirSync(full).sort()) if (child !== '.DS_Store') collect(`${path}/${child}`);
    } else if (stat.isFile()) {
      if ((path.startsWith('Sources/') && !/\.(swift|xcprivacy)$/.test(path)) || (path.startsWith('Tests/') && !path.endsWith('.swift'))) {
        throw new Error(`Unexpected package file: ${path}`);
      }
      files.push(path);
    } else {
      throw new Error(`Unsupported source entry: ${path}`);
    }
  }
  for (const entry of entries) collect(entry);
  mkdirSync(output, { recursive: true });
  for (const path of files) {
    mkdirSync(dirname(resolve(output, path)), { recursive: true });
    copyFileSync(resolve(source, path), resolve(output, path), constants.COPYFILE_EXCL);
  }
  return files.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write('Usage: node sdk/ios/scripts/export-package.mjs OUTPUT_DIRECTORY\nExports the Swift package to an empty directory outside the source checkout.\n');
  } else {
    try {
      if (args.length !== 1) throw new Error('Provide exactly one output directory. Use --help for usage.');
      const count = exportSwiftPackage(args[0]);
      process.stdout.write(`Exported ${count} Swift package files to ${resolve(args[0])}\n`);
    } catch (error) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    }
  }
}
