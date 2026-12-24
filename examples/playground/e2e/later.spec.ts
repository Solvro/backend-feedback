import { expect, test } from "@playwright/test";
import { dialog, launcher, message } from "./tools.ts";

// The example of the guide, `examples/next/app/later/feedback-later.tsx`, as it is.
const WIDGET_FILE = /\/assets\/src-.*\.js|\/feedback\/src\/index\.ts/;

test("the widget can come later, beside the application", async ({ page }) => {
  let arrived = () => {};
  const waiting = new Promise<void>((resolve) => (arrived = resolve));
  await page.route(WIDGET_FILE, async (route) => {
    await waiting;
    await route.continue();
  });
  await page.goto("/later.html");
  const answers = page.getByRole("button", { name: "Odpowiedzi" });
  await answers.click();
  await expect(answers).toHaveText("Odpowiedzi: 1");
  // Not there yet, and the application's own button knows.
  await page.getByRole("button", { name: "Zadaj pytanie" }).click();
  await expect(page.getByRole("link", { name: "Napisz do nas" })).toBeVisible();
  expect(await page.locator("solvro-feedback").count()).toBe(0);
  arrived();
  await expect(launcher(page)).toBeVisible();
  await page.getByRole("button", { name: "Zadaj pytanie" }).click();
  await expect(message(page)).toBeFocused();
  await expect(dialog(page).getByRole("radio", { name: "Pytanie" })).toBeChecked();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Zabierz przycisk" }).click();
  await expect(page.locator("solvro-feedback")).toHaveCount(0);
  await expect(answers).toHaveText("Odpowiedzi: 1");
});

test("when it cannot be loaded, the application does not notice", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const failed = page.waitForEvent("requestfailed", (request) => WIDGET_FILE.test(request.url()));
  await page.route(WIDGET_FILE, (route) => route.abort());
  await page.goto("/later.html");
  await failed;
  const answers = page.getByRole("button", { name: "Odpowiedzi" });
  await answers.click();
  await expect(answers).toHaveText("Odpowiedzi: 1");
  await page.getByRole("button", { name: "Zadaj pytanie" }).click();
  await expect(page.getByRole("link", { name: "Napisz do nas" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("without a key there is no widget, and nothing breaks", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/?service=http://service.test&app=");
  const own = page.getByRole("button", { name: "Zadaj pytanie" });
  await own.click();
  await page.getByRole("button", { name: "Wyczyść dane formularza" }).click();
  await expect(own).toBeVisible();
  await expect(page.locator("solvro-feedback")).toHaveCount(0);
  expect(errors).toEqual([]);
});
