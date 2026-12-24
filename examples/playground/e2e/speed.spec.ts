import { cpus } from "node:os";
import { expect, test } from "@playwright/test";
import { capture, dialog, open } from "./tools.ts";

// Run alone: `SPEED=1 pnpm exec playwright test speed --project=chromium`
test.skip(!process.env.SPEED, "a measurement, run on a quiet machine");
test.setTimeout(120_000);

test("no freeze longer than 200 ms on the longest page, 4x slower CPU", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "long tasks are reported only by Chromium");
  await open(page, "page=long");
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  // Prove that the slowdown works and that a freeze would be seen.
  const control = await page.evaluate(async () => {
    const seen = new Promise<number>((resolve) => {
      new PerformanceObserver((list) => resolve(list.getEntries()[0]!.duration)).observe({
        type: "longtask",
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    let sum = 0;
    for (let index = 0; index < 1e8; index++) sum += index % 7;
    return sum ? seen : 0;
  });
  expect(control).toBeGreaterThan(200);
  const results: { longest: number; all: number[]; total: number }[] = [];
  for (let run = 0; run < 3; run++) {
    await page.evaluate(() => {
      const tasks: number[] = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) tasks.push(Math.round(entry.duration));
      });
      observer.observe({ type: "longtask" });
      Object.assign(window, { tasks });
    });
    await page.waitForTimeout(500);
    const start = Date.now();
    await capture(page);
    const total = Date.now() - start;
    await page.waitForTimeout(500);
    const all = await page.evaluate(() => (window as unknown as { tasks: number[] }).tasks);
    await dialog(page).getByRole("button", { name: "Usuń obraz 1" }).click();
    results.push({
      longest: Math.max(0, ...all),
      all: all.sort((a, b) => b - a).slice(0, 8),
      total,
    });
  }
  const elements = await page.evaluate(() => document.querySelectorAll("*").length);
  console.log(JSON.stringify({ machine: cpus()[0]?.model, elements, control, results }, null, 1));
  for (const { longest } of results) expect(longest).toBeLessThanOrEqual(200);
});
