import { expect, test, type Page } from "@playwright/test";
import type { Report } from "@solvro/feedback";
import {
  capture,
  dialog,
  fits,
  launcher,
  look,
  message,
  noProblems,
  open,
  received,
  send,
  TEXT,
} from "./tools.ts";

const CHANGED = `${TEXT} Tylko w Firefoksie.`;
/** Every report that left the form, also the ones nobody answered. */
const tries = (page: Page) =>
  page.evaluate(() =>
    window.playground.mock.requests
      .filter(({ method }) => method === "POST")
      .map(({ body }) => JSON.parse(body) as Report),
  );
const number = (page: Page) => page.locator("[data-report-number]");
const stop = async (page: Page) => {
  await send(page).click();
  await dialog(page).getByRole("button", { name: "Przerwij" }).click();
  await expect(dialog(page)).toContainText("Wysyłanie przerwane");
};
/** The first version is stored, nobody hears about it, and the person stops waiting. */
const lose = async (page: Page) => {
  await open(page, "situation=earlier_handled&delay=20");
  await message(page).fill(TEXT);
  await send(page).click();
  await expect.poll(async () => (await received(page)).length).toBe(1);
  await dialog(page).getByRole("button", { name: "Przerwij" }).click();
  await expect(dialog(page)).toContainText("Wysyłanie przerwane");
};
const become = (page: Page, situation: "works") =>
  page.evaluate((next) => window.playground.mock.become(next), situation);

test("stopped, corrected and sent: a new id that replaces all earlier ones", async ({ page }) => {
  await open(page, "situation=slow");
  for (const text of ["Pierwsza", "Druga", "Druga"]) {
    await message(page).fill(text);
    await stop(page);
  }
  await message(page).fill("Trzecia");
  await page.evaluate(() => window.playground.mock.become("works"));
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const [a, b, again, c] = await tries(page);
  expect(a!.replaces).toBeUndefined();
  expect(b!.id).not.toBe(a!.id);
  expect(b!.replaces).toEqual([a!.id]);
  // Nothing was changed, so it is the same report.
  expect(again!.id).toBe(b!.id);
  expect(again!.replaces).toEqual([a!.id]);
  expect(c!.replaces).toEqual([b!.id, a!.id]);
  // One secret for all versions, and another one for the next report.
  expect(a!.correction_key).toMatch(/^[\w-]{43}$/);
  expect(new Set([a, b, again, c].map((report) => report!.correction_key)).size).toBe(1);
  await dialog(page).getByRole("button", { name: "Zamknij" }).last().click();
  await launcher(page).click();
  await message(page).fill("Inne zgłoszenie");
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const next = (await tries(page)).at(-1)!;
  expect(next.correction_key).not.toBe(a!.correction_key);
  expect(next.replaces).toBeUndefined();
});

test("a picture that was covered after a stop is another version", async ({ page }) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  await look(page, await capture(page));
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await page.evaluate(() => window.playground.mock.become("slow"));
  await stop(page);
  await look(page, dialog(page).locator("[data-picture=page]"));
  await dialog(page).getByRole("button", { name: "Zakryj więcej" }).click();
  await dialog(page).getByRole("button", { name: "Dodaj zasłonę" }).click();
  await dialog(page).getByRole("button", { name: "Gotowe" }).click();
  await expect(page.locator("[data-exact-picture]")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await page.evaluate(() => window.playground.mock.become("works"));
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const [first, second] = await tries(page);
  expect(second!.id).not.toBe(first!.id);
  expect(second!.replaces).toEqual([first!.id]);
});

test("the earlier version is gone, also when the change came after a reload", async ({ page }) => {
  await lose(page);
  const [first] = await tries(page);
  await page.reload();
  await launcher(page).click();
  await message(page).fill(CHANGED);
  await page.evaluate(() => window.playground.mock.become("works"));
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const [second] = await tries(page);
  expect(second!.replaces).toEqual([first!.id]);
  expect(second!.correction_key).toBe(first!.correction_key);
});

test("unchanged after a lost answer: one report and an ordinary confirmation", async ({ page }) => {
  await open(page, "situation=answer_lost&delay=20");
  await message(page).fill(TEXT);
  await send(page).click();
  // The second try goes out by itself.
  await expect(dialog(page)).toContainText("Dziękujemy, zgłoszenie dotarło");
  // The link went with the first answer.
  await expect(page.locator("[data-private-link]")).toHaveCount(0);
  await expect(page.locator("[data-link-lost]")).toHaveText(
    "Nie ma tu prywatnego linku do zgłoszenia, bo połączenie zerwało się, zanim do Ciebie dotarł.",
  );
  await noProblems(page);
  await fits(page);
  await expect(page.locator("[data-earlier]")).toHaveCount(0);
  expect(await received(page)).toHaveLength(1);
});

test("changed after a lost answer: only the corrected report stays", async ({ page }) => {
  await lose(page);
  await become(page, "works");
  await message(page).fill(CHANGED);
  await send(page).click();
  await expect(number(page)).toBeVisible();
  await expect(page.locator("[data-earlier]")).toHaveCount(0);
  expect((await received(page)).map(({ report }) => report.message)).toEqual([CHANGED]);
});

test("a version that was already handled: said plainly, with its private link", async ({
  page,
}) => {
  await lose(page);
  await message(page).fill(CHANGED);
  await send(page).click();
  const earlier = page.locator("[data-earlier]");
  await expect(earlier).toContainText("Wcześniejsza wersja też dotarła. Ktoś już się nią zajął");
  const both = await received(page);
  expect(both.map(({ report }) => report.message)).toEqual([TEXT, CHANGED]);
  await expect(earlier.getByRole("link", { name: "Zobacz wcześniejszą wersję" })).toHaveAttribute(
    "href",
    `https://feedback.invalid/r#${both[1]!.answer.earlier_receipt}`,
  );
  await expect(page.locator("[data-private-link]").getByRole("link")).toHaveAttribute(
    "href",
    `https://feedback.invalid/r#${both[1]!.answer.receipt}`,
  );
  await noProblems(page);
  await fits(page);
  await expect(page.locator("[data-link-lost]")).toHaveCount(0);
  // The application learns the number and nothing about the links.
  expect(await page.evaluate(() => window.playground.sent)).toEqual([both[1]!.answer.number]);
});

test("another text under the same id becomes a report of its own", async ({ page }) => {
  await open(page, "delay=20");
  await message(page).fill("Tekst z tej karty");
  // A copy of this draft in another window was faster.
  await page.evaluate(async () => {
    const [name] = Object.keys(sessionStorage).filter((key) => key.startsWith("solvro-feedback:"));
    const { id, key } = JSON.parse(sessionStorage.getItem(name!)!) as { id: string; key: string };
    const body = new FormData();
    const report = {
      id,
      correction_key: key,
      kind: "bug",
      message: "Tekst z innej karty",
      page: { url: "https://quiz.example/" },
    };
    body.append("report", JSON.stringify(report));
    const { service, app, fetch } = window.playground.mock.options;
    await fetch!(`${service}/api/v1/apps/${app}/reports`, { method: "POST", body });
  });
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const both = await received(page);
  expect(both.map(({ report }) => report.message)).toEqual([
    "Tekst z innej karty",
    "Tekst z tej karty",
  ]);
  // Nothing ties one to the other, and the number belongs to the text of this window.
  expect(both[1]!.report.id).not.toBe(both[0]!.report.id);
  expect(both[1]!.report.correction_key).not.toBe(both[0]!.report.correction_key);
  expect(both[1]!.report.replaces).toBeUndefined();
  await expect(number(page)).toHaveText(both[1]!.answer.number);
  await expect(page.locator("[data-private-link]")).toBeVisible();
  expect(await page.evaluate(() => window.playground.sent)).toEqual([both[1]!.answer.number]);
});

test("a copy of the draft in another window never replaces this report", async ({ page }) => {
  await lose(page);
  const [first] = await tries(page);
  const opened = page.waitForEvent("popup");
  await page.evaluate(() => void window.open(location.href.replace(/situation=\w+/, "")));
  const copy = await opened;
  await launcher(copy).click();
  await expect(message(copy)).toHaveValue(TEXT);
  await message(copy).fill(CHANGED);
  await send(copy).click();
  await expect(number(copy)).toBeVisible();
  const [other] = await tries(copy);
  expect(other!.id).not.toBe(first!.id);
  expect(other!.correction_key).not.toBe(first!.correction_key);
  expect(other!.replaces).toBeUndefined();
  // Here it is still the same report, also after a reload.
  await page.reload();
  await launcher(page).click();
  await become(page, "works");
  await send(page).click();
  await expect(number(page)).toBeVisible();
  expect((await tries(page))[0]!.id).toBe(first!.id);
});

test("a copy opened after this window was thanked and left is a report of its own", async ({
  page,
}) => {
  await lose(page);
  const opened = page.waitForEvent("popup");
  await page.evaluate(() => void window.open(location.href.replace(/situation=\w+/, "")));
  const copy = await opened;
  await become(page, "works");
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const thanked = (await tries(page)).at(-1)!;
  await page.close();
  await launcher(copy).click();
  await expect(message(copy)).toHaveValue(TEXT);
  await message(copy).fill(CHANGED);
  await send(copy).click();
  await expect(number(copy)).toBeVisible();
  const [other] = await tries(copy);
  expect(other!.id).not.toBe(thanked.id);
  expect(other!.correction_key).not.toBe(thanked.correction_key);
  expect(other!.replaces).toBeUndefined();
});

test("a version that stays without a link: the text says what to do", async ({ page }) => {
  await lose(page);
  await message(page).fill(CHANGED);
  await page.evaluate(() => {
    const { options } = window.playground.mock;
    window.playground.setOptions({
      release: "2026.12.2",
      fetch: async (input, init) => {
        const response = await options.fetch!(input, init);
        const answer = (await response.json()) as object;
        return Response.json({ ...answer, receipt: null, earlier_receipt: null });
      },
    });
  });
  await send(page).click();
  const earlier = page.locator("[data-earlier]");
  await expect(earlier).toContainText("wyślij nowe zgłoszenie i podaj w nim poniższy numer");
  await expect(earlier.getByRole("link")).toHaveCount(0);
});

test("the secret is nowhere to be seen", async ({ page }) => {
  const said: string[] = [];
  page.on("console", (entry) => said.push(entry.text()));
  await lose(page);
  await dialog(page).getByRole("button", { name: "Zobacz, co wyślemy" }).click();
  const [{ correction_key: key }] = (await tries(page)) as [Report];
  const drawn = await page
    .locator("solvro-feedback")
    .evaluate((host) => host.shadowRoot!.innerHTML);
  expect(drawn).not.toContain(key);
  expect(said.join()).not.toContain(key);
});
