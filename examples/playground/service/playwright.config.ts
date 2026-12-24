import { defineConfig, devices } from "@playwright/test";

/** The widget in a browser against the real service: `pnpm test:service`. */
export default defineConfig({
  testDir: ".",
  outputDir: "../test-results/service",
  globalSetup: "./start.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: process.env.CI ? 2 : 4,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 800 },
    locale: "pl-PL",
    trace: "retain-on-failure",
  },
});
