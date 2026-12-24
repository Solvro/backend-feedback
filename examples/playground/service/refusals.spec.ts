import type { Page } from "@playwright/test";
import { capture, dialog, look, message, outlast, send } from "../e2e/tools.ts";
import { expect, openForm, sentOver, spoil, test, type Moderator, type Spoil } from "./tools.ts";

const TEXT = "Wynik pokazuje 0%, a powinno być 80%.";
const picture = (part: string) => ({ part, origin: "file", hidden: 0 });

/** The service gave this code, the person sees what to do and keeps the text, nothing is stored. */
async function refused(page: Page, moderator: Moderator, code: string, words: RegExp) {
  const alert = dialog(page).getByRole("alert");
  await expect(alert).toContainText(words);
  await expect(message(page)).toHaveValue(TEXT);
  await expect(send(page)).toBeEnabled();
  expect(await page.evaluate(() => window.playground.errors)).toEqual([code]);
  const [sent] = await sentOver(page);
  expect(sent!.answer.code).toBe(code);
  expect(await moderator.has(sent!.report)).toBe(false);
  return sent!;
}

const SPOILED: Record<string, [Spoil, RegExp]> = {
  invalid_request: [{ report: { page: { url: "quiz" } } }, /usterka po naszej stronie/],
  message_empty: [{ report: { message: " \n " } }, /choć jedno zdanie/],
  message_too_long: [{ report: { message: "ż".repeat(10_001) } }, /za długi/],
  too_many_pictures: [
    {
      report: { pictures: ["p1", "p2", "p3", "p4", "p5"].map(picture) },
      files: { p1: 9, p2: 9, p3: 9, p4: 9, p5: 9 },
    },
    /Za dużo obrazów/,
  ],
  picture_invalid: [
    { report: { pictures: [picture("p1")] }, files: { p1: 900 } },
    /Nie możemy odczytać tego obrazu/,
  ],
  picture_too_large: [
    { report: { pictures: [picture("p1")] }, files: { p1: 5 * 1024 * 1024 + 1 } },
    /Ten obraz jest za duży/,
  ],
  report_too_large: [
    { report: { pictures: [picture("p1")] }, files: { p1: 17 * 1024 * 1024 } },
    /Obrazy razem są za duże/,
  ],
};
for (const [code, [change, words]] of Object.entries(SPOILED))
  test(code, async ({ page, moderator }) => {
    await openForm(page);
    await message(page).fill(TEXT);
    await spoil(page, change);
    await send(page).click();
    await refused(page, moderator, code, words);
    // Nothing of the refusal stays: the same report is good the second time.
    await send(page).click();
    await expect(page.locator("[data-report-number]")).toBeVisible();
  });

const PLACES: Record<string, [Parameters<typeof openForm>[1], RegExp]> = {
  app_unknown: [{ app: "6f1c5a52-3f0e-4c55-9d5e-0a4f0f7f1a11" }, /nie możemy ich przyjąć/],
  app_paused: [{ app: "paused" }, /wyłączone/],
  origin_not_allowed: [{ app: "elsewhere" }, /nie jest jeszcze połączona/],
};
for (const [code, [place, words]] of Object.entries(PLACES))
  test(code, async ({ page, moderator }) => {
    await openForm(page, place);
    await message(page).fill(TEXT);
    await send(page).click();
    await refused(page, moderator, code, words);
  });

test("busy: the form gives up only after a long time", async ({ page, moderator }) => {
  await openForm(page, { at: "broken" });
  await message(page).fill(TEXT);
  await page.clock.install();
  await send(page).click();
  await outlast(page, /za chwilę/);
  await refused(page, moderator, "busy", /za chwilę/);
  const all = await sentOver(page);
  expect(all.length).toBeGreaterThan(3);
  expect(new Set(all.map(({ report }) => `${report.id} ${report.correction_key}`)).size).toBe(1);
});

test("kind_not_accepted: when the form could not ask which kinds are accepted", async ({
  page,
  moderator,
}) => {
  await page.route("**/config", (route) => route.abort());
  await openForm(page, { app: "ideas" });
  await message(page).fill(TEXT);
  await send(page).click();
  await refused(page, moderator, "kind_not_accepted", /Wybierz inny/);
  await dialog(page).getByRole("radio", { name: "Pomysł" }).click();
  await send(page).click();
  await expect(page.locator("[data-report-number]")).toBeVisible();
});

test("only accepted kinds are offered", async ({ page }) => {
  await openForm(page, { app: "ideas" });
  await expect(dialog(page).getByRole("radio")).toHaveCount(2);
  await expect(dialog(page).getByRole("radio", { name: "Błąd" })).toHaveCount(0);
});

test("an id that another application has used is as good as a new one", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await openForm(other, { app: "ideas" });
  await message(other).fill("Zgłoszenie innej aplikacji");
  await send(other).click();
  await expect(other.locator("[data-report-number]")).toBeVisible();
  const [theirs] = await sentOver(other);

  await openForm(page);
  await message(page).fill(TEXT);
  await spoil(page, { report: { id: theirs!.report.id } });
  await send(page).click();
  await expect(page.locator("[data-report-number]")).toBeVisible();
  const [ours] = await sentOver(page);
  expect(ours!.status).toBe(201);
  expect(ours!.answer.number).not.toBe(theirs!.answer.number);
});

test("server_error: the picture and the text stay", async ({ page, moderator }) => {
  await openForm(page, { at: "full" });
  await message(page).fill(TEXT);
  await look(page, await capture(page));
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await send(page).click();
  await refused(page, moderator, "server_error", /po naszej stronie/);
  await expect(dialog(page).locator("[data-picture=page]")).toBeVisible();
});

test("rate_limited: says when to try again", async ({ page, moderator }) => {
  // The proxy in front of the service tells it where a request came from. This network has
  // sent far too much, see setup.py.
  await page.route(/\/reports$/, (route) =>
    route.continue({
      headers: { ...route.request().headers(), "x-forwarded-for": "203.0.113.9" },
    }),
  );
  await openForm(page);
  await message(page).fill(TEXT);
  await send(page).click();
  const { status } = await refused(page, moderator, "rate_limited", /za około (2\d|30|31) minut/);
  expect(status).toBe(429);
});
