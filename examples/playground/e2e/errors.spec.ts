import { expect, test, type Page } from "@playwright/test";
import type { Report } from "@solvro/feedback";
import {
  capture,
  dialog,
  launcher,
  look,
  message,
  noProblems,
  open,
  outlast,
  received,
  send,
  TEXT,
} from "./tools.ts";

/** Words a Polish text would not have; enough to notice a forgotten translation. */
const ENGLISH = /\b(the|send|again|error|failed|try|picture|report|please|server is|not found)\b/i;

const SENDING: Record<string, RegExp> = {
  invalid_request: /usterka po naszej stronie/,
  message_empty: /choć jedno zdanie/,
  message_too_long: /za długi/,
  too_many_pictures: /Za dużo obrazów/,
  report_too_large: /za duże/,
  origin_not_allowed: /nie jest jeszcze połączona/,
  app_paused: /wyłączone/,
  kind_not_accepted: /Wybierz inny/,
  app_unknown: /nie możemy ich przyjąć/,
  rate_limited: /za około 10 minut/,
  busy: /za chwilę/,
  server_error: /po naszej stronie/,
  offline: /Nie ma internetu/,
  unreachable: /połączyć z serwerem/,
  timed_out: /nie zapisze się dwa razy/,
  unexpected_answer: /coś innego/,
  proxy_page: /coś innego/,
  unknown_code: /Spróbuj później/,
};

for (const [situation, text] of Object.entries(SENDING))
  test(`${situation}: says what to do, keeps the text, also after a reload`, async ({ page }) => {
    await open(page, `situation=${situation}&delay=20`);
    await dialog(page).getByRole("radio", { name: "Pomysł" }).click();
    await message(page).fill(TEXT);
    const patient = situation === "busy" || situation === "unreachable";
    if (patient) await page.clock.install();
    await send(page).click();
    const alert = dialog(page).getByRole("alert");
    if (patient) await outlast(page, text);
    await expect(alert).toContainText(text);
    await expect(alert).toBeFocused();
    expect(await alert.innerText()).not.toMatch(ENGLISH);
    expect(await alert.innerText()).not.toMatch(/\b[45]\d\d\b/);
    await expect(message(page)).toHaveValue(TEXT);
    await expect(send(page)).toBeEnabled();
    const codes = await page.evaluate(() => window.playground.errors);
    expect(codes).toEqual([
      { proxy_page: "unexpected_answer", unknown_code: "sun_in_retrograde" }[situation] ??
        situation,
    ]);

    await page.reload();
    await launcher(page).click();
    await expect(message(page)).toHaveValue(TEXT);
    if (situation !== "kind_not_accepted")
      await expect(dialog(page).getByRole("radio", { name: "Pomysł" })).toBeChecked();
  });

test("an empty or too long text is explained before sending", async ({ page }) => {
  await open(page);
  await send(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("choć jedno zdanie");
  await message(page).fill("ż".repeat(10_003));
  await expect(dialog(page)).toContainText("O 3 znaki za dużo");
  await send(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("za długi o 3 znaki");
  await noProblems(page);
  expect(await received(page)).toEqual([]);
});

const posts = (page: Page) =>
  page.evaluate(() =>
    window.playground.mock.requests
      .filter(({ method }) => method === "POST")
      .map(({ body }) => JSON.parse(body) as Report),
  );

test("ad blockers are mentioned the second time, and a repeat is the same report", async ({
  page,
}) => {
  await open(page, "situation=unreachable&delay=20");
  await message(page).fill(TEXT);
  await page.clock.install();
  await send(page).click();
  await outlast(page, /połączyć z serwerem/);
  await expect(dialog(page).getByRole("alert")).not.toContainText("reklam");
  await send(page).click();
  await outlast(page, /reklam/);
  await page.evaluate(() => window.playground.mock.become("works"));
  await send(page).click();
  await page.clock.runFor(100);
  await expect(page.locator("[data-report-number]")).toBeVisible();
  const all = await posts(page);
  expect(all.length).toBeGreaterThan(4);
  for (const { id, correction_key } of all)
    expect([id, correction_key]).toEqual([all[0]!.id, all[0]!.correction_key]);
});

test("busy at first: one calm line, no error, and the picture is still there at the end", async ({
  page,
}) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  await look(page, await capture(page));
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await page.evaluate(() => {
    window.playground.mock.become("busy_at_first");
    // Everything that is ever said while it goes on trying.
    const root = document.querySelector("solvro-feedback")!.shadowRoot!;
    const said = ((window as unknown as { said: string[] }).said = []) as string[];
    new MutationObserver(() => {
      for (const line of root.querySelectorAll("[role=alert],[role=status]")) {
        const text = line.textContent!.trim();
        if (text && said.at(-1) !== text) said.push(text);
      }
    }).observe(root, { subtree: true, childList: true, characterData: true });
  });
  await page.clock.install();
  await send(page).click();
  await expect.poll(async () => (await posts(page)).length).toBe(1);
  await page.clock.runFor(9_000);
  const line = "To trwa dłużej niż zwykle, ale próbujemy dalej. Możesz poczekać albo przerwać.";
  await expect(dialog(page)).toContainText(line);
  await expect(dialog(page).locator("[data-picture=page]")).toBeVisible();
  await expect(message(page)).toHaveValue(TEXT);
  await noProblems(page);
  await expect
    .poll(async () => {
      await page.clock.runFor(1_000);
      return page.locator("[data-report-number]").count();
    })
    .toBe(1);
  const said = await page.evaluate(() => (window as unknown as { said: string[] }).said);
  expect(said.filter((text) => /zajęty|połączyć|usterka/.test(text))).toEqual([]);
  expect(said.filter((text) => text.includes(line))).toHaveLength(1);
  expect(await page.evaluate(() => window.playground.errors)).toEqual([]);
  const all = await posts(page);
  expect(all).toHaveLength(3);
  expect(all[1]).toEqual(all[0]);
  expect(all[2]).toEqual(all[0]);
  const [{ pictures }] = (await received(page)) as [Awaited<ReturnType<typeof received>>[number]];
  expect(Object.keys(pictures)).toEqual(["p1"]);
});

test("stopped between two tries: nothing more is sent", async ({ page }) => {
  await open(page, "situation=busy&delay=20");
  await message(page).fill(TEXT);
  await page.clock.install();
  await send(page).click();
  await expect.poll(async () => (await posts(page)).length).toBe(1);
  await dialog(page).getByRole("button", { name: "Przerwij" }).click();
  await expect(dialog(page)).toContainText("Wysyłanie przerwane");
  await page.clock.runFor(60_000);
  expect(await posts(page)).toHaveLength(1);
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
});

test("offline: the text is kept, nothing is sent alone, the person sends it later", async ({
  page,
  context,
}) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  await context.setOffline(true);
  await send(page).click();
  const alert = dialog(page).getByRole("alert");
  await expect(alert).toContainText("Tekst jest zapisany w tej karcie");
  await expect(send(page)).toHaveAttribute("aria-disabled", "true");
  await context.setOffline(false);
  await expect(send(page)).not.toHaveAttribute("aria-disabled", "true");
  await page.waitForTimeout(500);
  expect(await received(page)).toEqual([]);
  await send(page).click();
  await expect(page.locator("[data-report-number]")).toBeVisible();
});

test("a slow answer can be stopped, and closing never loses the text", async ({ page }) => {
  await open(page, "situation=slow");
  await message(page).fill(TEXT);
  await send(page).click();
  await dialog(page).getByRole("button", { name: "Przerwij" }).click();
  await expect(dialog(page)).toContainText("Wysyłanie przerwane");
  await expect(send(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await launcher(page).click();
  await expect(message(page)).toHaveValue(TEXT);
});
