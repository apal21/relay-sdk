import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  // Exercise the RN browser wrapper against this checkout, not a stale installed SDK.
  resolve: { alias: [{ find: /^@feedbackrelay\/web$/, replacement: fileURLToPath(new URL("../src/index.ts", import.meta.url)) }] },
});
