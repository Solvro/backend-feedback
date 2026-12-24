import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PORT ?? 4317);
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 };

// Tests are independent, so they can be split: `--project`, `--shard` or a single file.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: process.env.CI ? 2 : 4,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: process.env.CI ? [["github"], ["list"]] : [["line"]],
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure", locale: "pl-PL" },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    { name: "chromium-phone", use: { ...devices["Desktop Chrome"], ...phone } },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"], viewport: { width: 1280, height: 800 } },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 800 } },
    },
    { name: "webkit-phone", use: { ...devices["Desktop Safari"], ...phone } },
  ],
  webServer: {
    command: `pnpm build && pnpm exec vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
  },
});
