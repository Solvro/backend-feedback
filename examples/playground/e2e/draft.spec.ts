import { expect, test } from "@playwright/test";
import { capture, dialog, launcher, message, open, send, TEXT, visit } from "./tools.ts";

const stored = (page: import("@playwright/test").Page) =>
  page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }));

test("Escape and a reload keep the text and the kind; switches go back to off", async ({
  page,
}) => {
  await open(page);
  await dialog(page).getByRole("radio", { name: "Pytanie" }).click();
  await message(page).fill(TEXT);
  await dialog(page).getByRole("switch").first().click();
  await expect(dialog(page).getByRole("switch").first()).toBeChecked();
  await page.keyboard.press("Escape");
  await launcher(page).click();
  await expect(message(page)).toHaveValue(TEXT);
  await expect(dialog(page).getByRole("switch").first()).not.toBeChecked();
  await page.reload();
  await launcher(page).click();
  await expect(message(page)).toHaveValue(TEXT);
  await expect(dialog(page).getByRole("radio", { name: "Pytanie" })).toBeChecked();
});

test("the draft holds no person, no details and no picture, and says which pictures are gone", async ({
  page,
}) => {
  await open(page);
  await message(page).fill(TEXT);
  for (const line of await dialog(page).getByRole("switch").all()) await line.click();
  await capture(page);
  const text = await stored(page);
  expect(text).toContain(TEXT);
  expect(text).not.toMatch(/Ada|Kowalska|uczelnia\.example|u-42|browser|errors|data:|blob:/);
  await page.reload();
  await launcher(page).click();
  await expect(dialog(page)).toContainText("trzeba dodać 1 obraz jeszcze raz");
});

test("sending clears the draft", async ({ page }) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  expect(await stored(page)).toContain(TEXT);
  await send(page).click();
  await expect(page.locator("[data-report-number]")).toBeVisible();
  expect(await stored(page)).not.toContain(TEXT);
});

for (const [name, next] of [
  ["another person", "ewa"],
  ["sign-out", "nobody"],
  ["a sign-out the host does not name", "unknown"],
] as const)
  test(`${name} sees nothing of the draft`, async ({ page }) => {
    await open(page);
    await message(page).fill(TEXT);
    await page.evaluate((person) => window.playground.setPerson(person), next);
    await expect(message(page)).toHaveValue("");
    expect(await stored(page)).not.toContain(TEXT);
  });

test("signing in keeps the text, as the form itself advises it", async ({ page }) => {
  await open(page, "person=nobody");
  await message(page).fill(TEXT);
  await page.evaluate(() => window.playground.setPerson("ada"));
  await expect(message(page)).toHaveValue(TEXT);
  await page.keyboard.press("Escape");
  await page.reload();
  // The reload signs out again, so the text is not for whoever sits there now.
  await launcher(page).click();
  await expect(message(page)).toHaveValue("");
});

test("signing in on another page and coming back keeps the text", async ({ page }) => {
  await open(page, "person=nobody");
  await message(page).fill(TEXT);
  await visit(page, "person=ada");
  await launcher(page).click();
  await expect(message(page)).toHaveValue(TEXT);
  await page.evaluate(() => window.playground.setPerson("ewa"));
  await expect(message(page)).toHaveValue("");
  expect(await stored(page)).not.toContain(TEXT);
});

test("sign-out on the confirmation keeps the number and takes the private link", async ({
  page,
}) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  await send(page).click();
  await expect(page.locator("[data-private-link]")).toBeVisible();
  const number = await page.locator("[data-report-number]").innerText();
  await page.evaluate(() => window.playground.setPerson("nobody"));
  await expect(page.locator("[data-private-link]")).toHaveCount(0);
  await expect(page.locator("[data-report-number]")).toHaveText(number);
});

test("another person after a reload sees nothing either", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await visit(page, "person=ewa");
  expect(await stored(page)).not.toContain(TEXT);
  await launcher(page).click();
  await expect(message(page)).toHaveValue("");
});

test("a session that is still loading does not lose the draft", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await visit(page, "person=unknown");
  await launcher(page).click();
  await expect(message(page)).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.playground.setPerson("ada"));
  await launcher(page).click();
  await expect(message(page)).toHaveValue(TEXT);
});

test("clear() removes everything at once", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Wyczyść dane formularza" }).click();
  expect(await stored(page)).not.toContain(TEXT);
  await launcher(page).click();
  await expect(message(page)).toHaveValue("");
});

test("blocked storage is said plainly, and nothing claims the text was saved", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await open(page, "situation=server_error&delay=20");
  await message(page).fill(TEXT);
  await expect(dialog(page)).toContainText("Zostań na tej stronie, dopóki go nie wyślesz");
  await send(page).click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await expect(dialog(page)).not.toContainText("Tekst jest zapisany");
  expect(await page.evaluate(() => window.playground.errors)).toEqual([
    "draft_not_saved",
    "server_error",
  ]);
});

test("the mock can block storage too", async ({ page }) => {
  await open(page, "situation=draft_not_saved&delay=20");
  await message(page).fill(TEXT);
  await expect(dialog(page)).toContainText("Zostań na tej stronie");
});
