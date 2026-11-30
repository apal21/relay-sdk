import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/replay.ts"],
  format: ["esm"],
  platform: "browser",
  target: "es2022",
  dts: true,
  sourcemap: false,
  splitting: true,
  clean: true,
  minify: true,
  noExternal: ["html2canvas"],
  esbuildOptions(options) { options.mainFields = ["module", "browser", "main"]; },
});
