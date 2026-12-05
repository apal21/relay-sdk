import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/browser.spec.ts",
  fullyParallel: true,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:4173", viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1, trace: "retain-on-failure", launchOptions: { timeout: 20_000 } },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 } },
  ],
  webServer: { command: "npm run dev -- --host 127.0.0.1 --config tests/vite.config.ts", url: "http://127.0.0.1:4173/tests/fixture.html", reuseExistingServer: !process.env.CI, timeout: 30_000 },
});
