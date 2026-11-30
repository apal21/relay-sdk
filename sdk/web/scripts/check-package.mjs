import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

const root = fileURLToPath(new URL("../", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "relay-web-package-"));
try {
  const packed = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--cache", join(temporary, "npm-cache"), "--pack-destination", temporary], { cwd: root, encoding: "utf8" }));
  const output = Array.isArray(packed) ? packed : Object.values(packed);
  const tarball = join(temporary, output[0].filename);
  execFileSync("tar", ["-xzf", tarball, "-C", temporary]);
  writeFileSync(join(temporary, "check.mjs"), `
    import { createRelayClient } from './package/dist/index.js';
    import { createReplayRecorder } from './package/dist/replay.js';
    // Also load the lazy renderer in an isolated directory with no node_modules.
    for (const filename of ${JSON.stringify(output[0].files.filter((file) => file.path.endsWith(".js")).map((file) => file.path))}) await import('./package/' + filename);
    const client = createRelayClient({ appId: 'example.package', teamId: 'team', relayId: 'contact', publishableKey: 'pk_example' });
    let failed = false;
    try { await client.send({}); } catch (error) { failed = /browser/.test(error.message); }
    if (!failed) throw new Error('SSR send should fail predictably');
    client.destroy();
    const replay = createReplayRecorder(); replay.clear(); replay.destroy();
    console.log('Packed package imports in Node without DOM globals.');
  `);
  execFileSync(process.execPath, [join(temporary, "check.mjs")], { cwd: temporary, stdio: "inherit" });
  if (!output[0].files.some((file) => /html2canvas.*\.js$/.test(file.path))) throw new Error("Packed package is missing its lazy capture chunk.");
  if (output[0].files.some((file) => /(^|\/)(src|tests|example|node_modules)\/|\.map$/.test(file.path))) throw new Error("Packed package includes development files.");
  if (!output[0].files.some((file) => file.path === "THIRD_PARTY_NOTICES")) throw new Error("Packed renderer needs third-party notices.");
  for (const path of ["dist/replay.js", "dist/replay.d.ts"]) if (!output[0].files.some(file => file.path === path)) throw new Error("Packed package is missing optional replay exports.");
  const manifest = JSON.parse(readFileSync(join(temporary, "package/package.json"), "utf8"));
  if (manifest.license !== "Apache-2.0" || readFileSync(join(temporary, "package/LICENSE"), "utf8") !== readFileSync(join(root, "LICENSE"), "utf8")) throw new Error("Packed package needs the Apache-2.0 declaration and full license.");
  if (Object.keys(manifest.dependencies ?? {}).length) throw new Error("The self-contained package should not install duplicate external runtime code.");
  for (const file of output[0].files.filter((file) => file.path.endsWith(".js"))) {
    const bytes = readFileSync(join(temporary, "package", file.path));
    console.log(`${file.path}: ${bytes.length} bytes, ${gzipSync(bytes).length} bytes gzip`);
  }
  console.log(`Tarball: ${output[0].size} bytes; ${output[0].files.length} files, no source maps or development files.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
