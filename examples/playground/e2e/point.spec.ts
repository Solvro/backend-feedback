import { expect, test } from "@playwright/test";
import { dialog, message, noProblems, open, send, sentReport, TEXT, look } from "./tools.ts";

const layer = (page: import("@playwright/test").Page) => page.locator("[data-point-layer]");
const start = async (page: import("@playwright/test").Page) => {
  await dialog(page).getByRole("button", { name: "Wskaż miejsce" }).click();
  await expect(layer(page)).toBeFocused();
};

test.describe("one input at a time", () => {
  test("mouse: the page does not react, and the element goes with the report", async ({ page }) => {
    await open(page, "delay=20");
    await message(page).fill(TEXT);
    const button = page.getByRole("button", { name: "Zakończ", includeHidden: true }).first();
    const box = (await button.boundingBox())!;
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      document.addEventListener("click", () => seen.push("click"));
    });
    await start(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator("[data-point-outline]")).toBeVisible();
    await expect(layer(page).getByRole("status")).toContainText("Zakończ");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const row = dialog(page).locator("[data-picture=page]");
    await expect(row).toContainText("Zakończ", { timeout: 12_000 });
    await expect(message(page)).toHaveValue(TEXT);
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
    await look(page, row);
    await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
    await send(page).click();
    const { report } = await sentReport(page);
    expect(report.spots).toHaveLength(1);
    expect(report.spots![0]!.what).toContain("Zakończ");
  });

  test("keyboard: Tab chooses, Enter confirms", async ({ page }) => {
    await open(page);
    await start(page);
    await page.keyboard.press("Tab");
    await expect(page.locator("[data-point-outline]")).toBeVisible();
    const first = await layer(page).getByRole("status").innerText();
    await page.keyboard.press("ArrowDown");
    await expect(layer(page).getByRole("status")).not.toHaveText(first);
    await noProblems(page);
    await page.keyboard.press("Shift+Tab");
    await expect(layer(page).getByRole("status")).toHaveText(first);
    await page.keyboard.press("Enter");
    await expect(dialog(page).locator("[data-picture=page]")).toBeVisible({ timeout: 12_000 });
    await expect(
      dialog(page).locator("[data-picture=page]").getByRole("button").first(),
    ).toBeFocused();
  });

  test("Escape returns with the text intact", async ({ page }) => {
    await open(page);
    await message(page).fill(TEXT);
    await start(page);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeVisible();
    await expect(message(page)).toHaveValue(TEXT);
    await expect(dialog(page).getByRole("button", { name: "Wskaż miejsce" })).toBeFocused();
    await expect(dialog(page).locator("[data-picture]")).toHaveCount(0);
  });
});

test("keys work also when focus is on the page", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await start(page);
  await page.evaluate(() => {
    (document.querySelector("solvro-feedback") as HTMLElement).shadowRoot
      ?.querySelector<HTMLElement>("[data-point-layer]")
      ?.blur();
  });
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("[data-point-outline]")).toBeVisible();
  await expect(layer(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(message(page)).toHaveValue(TEXT);
});

test("a tool that cannot be loaded leaves the form as it was", async ({ page }) => {
  const file = /\/assets\/point-layer-.*\.js|\/point-layer\.tsx/;
  await page.route(file, (route) => route.abort());
  await open(page);
  await message(page).fill(TEXT);
  await dialog(page).getByRole("button", { name: "Wskaż miejsce" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Nie udało się otworzyć narzędzia");
  await expect(message(page)).toHaveValue(TEXT);
  await page.unroute(file);
  await start(page);
});

test("finger: a tap shows the choice, a second press confirms it", async ({ page }, info) => {
  test.skip(!info.project.use.hasTouch, "needs a touch screen");
  await open(page);
  await message(page).fill(TEXT);
  await start(page);
  const heading = page.locator("main h1").first();
  const box = (await heading.boundingBox())!;
  const y = Math.max(box.y + 5, 260);
  await page.touchscreen.tap(60, y);
  await expect(page.locator("[data-point-outline]")).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  await layer(page).getByRole("button", { name: "Szerzej" }).tap();
  await noProblems(page);
  await layer(page).getByRole("button", { name: "Wybierz to" }).tap();
  await expect(dialog(page).locator("[data-picture=page]")).toBeVisible({ timeout: 12_000 });
  await expect(message(page)).toHaveValue(TEXT);
});

test("private parts are never named", async ({ page }) => {
  await open(page, "page=fields");
  await start(page);
  const said = new Set<string>();
  for (let index = 0; index < 60; index++) {
    await page.keyboard.press("Tab");
    said.add(await layer(page).getByRole("status").innerText());
  }
  const values = await page.evaluate(() => Object.values(window.fields.values).flat() as string[]);
  const text = [...said].join("\n");
  expect(said.size).toBeGreaterThan(8);
  for (const value of values) if (value.length > 3) expect(text).not.toContain(value);
});
