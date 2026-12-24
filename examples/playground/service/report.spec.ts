import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request } from "@playwright/test";
import type { Report } from "@solvro/feedback";
import { capture, dialog, look, message, send } from "../e2e/tools.ts";
import {
  backend,
  differences,
  expect,
  onGitHub,
  openForm,
  sentOver,
  spoil,
  test,
  type Moderator,
  type Sent,
} from "./tools.ts";

const TEXT = "Po wysłaniu quizu wynik pokazuje 0%.\n\nPowinno być <b>80%</b> & „zaliczone” 🎓";
const number = (page: Page) => page.locator("[data-report-number]");

const EXAMPLE = JSON.parse(
  readFileSync(join(backend, "reports/tests/example-report.json"), "utf8"),
) as Report;
/** Every field with a type, such as `pictures.hidden: number`. */
function fieldsOf(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => fieldsOf(item, path)))];
  if (!value || typeof value !== "object") return [`${path}: ${typeof value}`];
  return (
    Object.entries(value)
      // The application names its values, and the others appear only when they are needed.
      .filter(([name]) => !["values", "values_missing", "trap", "replaces"].includes(name))
      .flatMap(([name, item]) => fieldsOf(item, path ? `${path}.${name}` : name))
      .sort()
  );
}

/** Names and values of the lists in one part of the moderator's page. */
const facts = (page: Page) =>
  page
    .locator(".rv-private dt")
    .evaluateAll((names) =>
      Object.fromEntries(
        names.map((name) => [name.textContent, name.nextElementSibling?.textContent?.trim()]),
      ),
    );

test("everything a person sends reaches the moderator unchanged", async ({ page, moderator }) => {
  await openForm(page, { query: "code=TAJNE#sekcja" });
  // More errors than a report may hold.
  await page.evaluate(() => {
    for (let count = 1; count <= 23; count++) console.error(`Nie wczytano pytania ${count}`);
  });
  await page.route("**/quiz.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: 'throw Error("Brak wyniku")' }),
  );
  await page.addScriptTag({ url: "/quiz.js" });
  await message(page).fill(TEXT);

  // A place on the page. Its picture has the lecturer's address and phone number covered.
  await dialog(page).getByRole("button", { name: "Wskaż miejsce" }).click();
  await expect(page.locator("[data-point-layer]")).toBeFocused();
  const button = (await page.getByTestId("finish-quiz").boundingBox())!;
  await page.mouse.move(button.x + 9, button.y + 9);
  await page.mouse.click(button.x + 9, button.y + 9);
  const row = dialog(page).locator("[data-picture=page]");
  await expect(row).toBeVisible({ timeout: 12_000 });
  await look(page, row);
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  // A photo from the disk.
  const photo = await page.screenshot({ type: "jpeg", quality: 80 });
  await dialog(page)
    .locator("input[type=file]")
    .setInputFiles({ name: "zdjecie.jpg", mimeType: "image/jpeg", buffer: photo });
  await look(page, dialog(page).locator("[data-picture=file]"));
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  for (const choice of await dialog(page).getByRole("switch").all()) await choice.click();
  await send(page).click();
  await expect(number(page)).toBeVisible();

  const [sent] = await sentOver(page);
  const { report, files, status, answer } = sent!;
  expect(status).toBe(201);
  expect(answer).toMatchObject({ state: "received", public_url: null });
  await expect(number(page)).toHaveText(answer.number);
  expect(report.message).toBe(TEXT);
  expect(report.page.url).not.toMatch(/TAJNE|sekcja|\?|#/);
  expect(report.pictures).toHaveLength(2);
  expect(report.pictures![0]!.hidden).toBeGreaterThan(0);
  expect(report.spots).toHaveLength(1);

  // The service's own tests send the same example.
  expect(fieldsOf(report)).toEqual(fieldsOf(EXAMPLE));

  const panel = await moderator.page();
  await panel.goto(moderator.address(report));
  await expect(panel.locator(".rv-head h1")).toHaveText(answer.number);
  await expect(panel.locator("#kind")).toHaveValue(report.kind);
  expect(await panel.locator(".rv-text").textContent()).toBe(TEXT);

  const details = report.details!;
  const shown = await facts(panel);
  expect(shown).toMatchObject({
    "Imię i nazwisko": report.person!.name,
    "E-mail": report.person!.email,
    Identyfikator: report.person!.id,
    Tytuł: report.page.title,
    Adres: report.page.url,
    Przeglądarka: details.browser,
    System: details.system,
    Język: details.language,
    Okno: `${details.window!.width} × ${details.window!.height}`,
    "Gęstość pikseli": String(details.pixel_density).replace(".", ","),
    Połączenie: details.online ? "online" : "offline",
    "Język strony": report.language,
    "User-Agent": await page.evaluate(() => navigator.userAgent),
  });
  expect(shown["Szablon adresu"]).toContain(report.page.route);
  expect(shown["Szablon adresu"]).toContain("Szablon jest na liście aplikacji");
  for (const [name, value] of Object.entries(details.values!))
    expect(shown[name]).toBe(typeof value === "string" ? value : JSON.stringify(value));
  const errors = panel.locator(".rv-errors li");
  await expect(errors).toHaveCount(details.errors!.length);
  for (const [index, error] of details.errors!.entries()) {
    await expect(errors.nth(index)).toContainText(error.message);
    await expect(errors.nth(index)).toContainText(error.time);
    if (error.place) await expect(errors.nth(index)).toContainText(error.place);
  }
  expect(details.errors_dropped).toBeGreaterThan(0);
  await expect(panel.locator(".rv-private")).toContainText(
    `Pominięte błędy: ${details.errors_dropped}.`,
  );
  const [spot] = report.spots!;
  await expect(panel.locator(".rv-private ol:not(.rv-errors) li")).toHaveText(
    `${spot!.what}, w: ${spot!.under} (${spot!.hook}), obraz 1`,
  );
  expect(shown["Wersja aplikacji"]).toContain(report.release);
  await expect(panel.locator("#preview")).toContainText(report.release!);

  const pictures = panel.locator(".rv-pictures li");
  await expect(pictures).toHaveCount(2);
  await expect(pictures.nth(0)).toContainText(`zakryte miejsca: ${report.pictures![0]!.hidden}.`);
  await expect(pictures.nth(1)).toContainText("Plik wybrany przez osobę");
  for (const [index, { part }] of report.pictures!.entries()) {
    const source = await pictures.nth(index).locator("img").getAttribute("src");
    const stored = await moderator.request.get(new URL(source!, panel.url()).href);
    const file = files[part]!;
    expect(stored.headers()["content-type"]).toBe(file.type);
    const { most, average } = await differences(
      page,
      file.base64,
      (await stored.body()).toString("base64"),
    );
    // The service writes every picture anew, so that nothing can hide in the file. A PNG keeps
    // every pixel. A JPEG cannot, but nobody will see the difference.
    if (file.type === "image/png") expect(most).toBe(0);
    else expect(average).toBeLessThan(2);
  }

  // Published by a moderator: the text, and nothing about the person or their page.
  await panel.getByRole("button", { name: "Opublikuj na GitHubie" }).click();
  await expect.poll(() => onGitHub(answer.number)).toBeDefined();
  const text = (await onGitHub(answer.number))!;
  expect(text.body).toContain("Po wysłaniu quizu wynik pokazuje 0%.");
  expect(text.body).toContain("/quiz/[quizId]");
  expect(text.labels).toContain("feedback");
  expect(JSON.stringify(text)).not.toMatch(/Ada|Kowalska|u-42|3f2a|Nie wczytano|Zakończ|TAJNE/);
});

test("an idea alone: nothing else is sent, and nothing else is shown", async ({
  page,
  moderator,
}) => {
  await openForm(page);
  await dialog(page).getByRole("radio", { name: "Pomysł" }).click();
  await message(page).fill("Tryb ciemny");
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const [{ report, files, status }] = (await sentOver(page)) as [
    Awaited<ReturnType<typeof sentOver>>[number],
  ];
  expect(status).toBe(201);
  expect(files).toEqual({});
  expect(Object.keys(report).sort()).toEqual([
    "correction_key",
    "id",
    "kind",
    "language",
    "message",
    "page",
    "release",
  ]);

  const panel = await moderator.page();
  await panel.goto(moderator.address(report));
  await expect(panel.locator("#kind")).toHaveValue("idea");
  await expect(panel.locator(".rv-text")).toHaveText("Tryb ciemny");
  await expect(panel.locator(".rv-private")).toContainText("Nie podała danych.");
  await expect(panel.locator(".rv-pictures")).toHaveCount(0);
  expect(Object.keys(await facts(panel)).sort()).toEqual(
    ["Tytuł", "Adres", "Szablon adresu", "Wersja aplikacji", "Język strony", "User-Agent"].sort(),
  );
});

test("a repeat after a lost answer is one report with the same number", async ({ page }) => {
  await openForm(page);
  await message(page).fill("Tylko raz");
  // The stored picture is another file than the sent one, and still counts as the same.
  await look(page, await capture(page));
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await dialog(page).getByRole("switch").first().click();
  await spoil(page, { loseAnswer: true });
  await send(page).click();
  // The second try goes out by itself.
  await expect(number(page)).toBeVisible();

  const [first, second] = await sentOver(page);
  expect([first!.status, second!.status]).toEqual([201, 200]);
  expect(second!.report.id).toBe(first!.report.id);
  expect(second!.answer).toEqual({ ...first!.answer, receipt: null });
  expect(second!.answer.earlier_version_kept).toBe(false);
  await expect(number(page)).toHaveText(first!.answer.number);
  await expect(dialog(page)).toContainText("Dziękujemy, zgłoszenie dotarło");
  // The secret is given once, and it got lost with the first answer.
  expect(first!.answer.receipt).toBeTruthy();
  await expect(page.locator("[data-private-link]")).toHaveCount(0);
  await expect(page.locator("[data-link-lost]")).toContainText("Nie ma tu prywatnego linku");
});

/** A window opened by the page begins with a copy of what the page has stored, also the draft. */
test.describe("a second window with a copy of the draft", () => {
  const FIRST = "Wynik pokazuje 0%";
  const SECOND = "Lista grup jest pusta";
  const copyOf = async (page: Page) => {
    const opened = page.waitForEvent("popup");
    await page.evaluate(() => void window.open(location.href));
    const copy = await opened;
    await copy.locator(".sfb-open").click();
    await expect(message(copy)).toHaveValue(FIRST);
    return copy;
  };
  const deliver = async (page: Page) => {
    await send(page).click();
    await expect(number(page)).toBeVisible();
    const last = (await sentOver(page)).at(-1)!;
    // The number on the screen is that of this very text.
    await expect(number(page)).toHaveText(last.answer.number);
    expect(last.answer.earlier_version_kept).toBe(false);
    return last;
  };
  /** The service itself says what it has. */
  const textOf = async (moderator: Moderator, { report }: Sent) => {
    const answer = await moderator.request.get(moderator.address(report));
    expect(answer.status()).toBe(200);
    return answer.text();
  };

  /** What tells the copy apart, and how many times it has to be sent. */
  const WAYS = [
    { by: "by the lock of the first window", locks: true, marks: true, sends: 1 },
    { by: "by the mark of a sent draft", locks: false, marks: true, sends: 1 },
    { by: "by the answer of the service", locks: false, marks: false, sends: 2 },
  ];
  for (const { by, locks, marks, sends } of WAYS)
    test(`sends a report of its own, told apart ${by}`, async ({ page, context, moderator }) => {
      // Missing without a secure connection.
      if (!locks)
        await context.addInitScript(
          () => void Reflect.deleteProperty(Navigator.prototype, "locks"),
        );
      await openForm(page);
      await message(page).fill(FIRST);
      const copy = await copyOf(page);
      const first = await deliver(page);
      if (!marks) await page.evaluate(() => localStorage.removeItem("solvro-feedback-sent"));
      await message(copy).fill(SECOND);
      const second = await deliver(copy);
      expect(second.answer.number).not.toBe(first.answer.number);
      expect(second.report.replaces).toBeUndefined();
      expect(await sentOver(copy)).toHaveLength(sends);
      expect(await textOf(moderator, first)).toContain(FIRST);
      expect(await textOf(moderator, second)).toContain(SECOND);
    });

  test("does not replace a report whose answer got lost", async ({ page, moderator }) => {
    await openForm(page);
    await message(page).fill(FIRST);
    await spoil(page, { loseAnswer: true, always: true });
    await send(page).click();
    await expect.poll(async () => (await sentOver(page)).length).toBeGreaterThan(0);
    await dialog(page).getByRole("button", { name: "Przerwij" }).click();
    await spoil(page, undefined);
    const copy = await copyOf(page);
    await message(copy).fill(SECOND);
    const second = await deliver(copy);
    // The first window tries once more: it is the same report as before, and it is still there.
    const first = await deliver(page);
    expect(first.report.id).toBe((await sentOver(page))[0]!.report.id);
    expect(first.status).toBe(200);
    expect(first.answer.number).not.toBe(second.answer.number);
    expect(await textOf(moderator, first)).toContain(FIRST);
    expect(await textOf(moderator, second)).toContain(SECOND);
  });
});

test.describe("a corrected report", () => {
  /** The first version is stored, and the person never hears about it. */
  const loseFirst = async (page: Page) => {
    await openForm(page);
    await message(page).fill("Pierwsza wersja");
    await spoil(page, { loseAnswer: true, always: true });
    await send(page).click();
    await expect.poll(async () => (await sentOver(page)).length).toBeGreaterThan(0);
    await dialog(page).getByRole("button", { name: "Przerwij" }).click();
    await spoil(page, undefined);
    return (await sentOver(page))[0]!;
  };
  const correct = async (page: Page) => {
    await message(page).fill("Druga wersja");
    await send(page).click();
    await expect(number(page)).toBeVisible();
    return (await sentOver(page)).at(-1)!;
  };

  test("takes the place of the version that had arrived", async ({ page, moderator }) => {
    const first = await loseFirst(page);
    expect(await moderator.has(first.report)).toBe(true);
    const second = await correct(page);
    expect(second.status).toBe(201);
    expect(second.report.replaces).toEqual([first.report.id]);
    expect(second.answer.replaced).toBe(true);
    await expect(page.locator("[data-earlier]")).toHaveCount(0);
    await expect(page.locator("[data-private-link]")).toBeVisible();
    expect(await moderator.has(first.report)).toBe(false);
    expect(await moderator.has(second.report)).toBe(true);
  });

  test("wins over an earlier version that arrives later", async ({ page, moderator }) => {
    await openForm(page);
    let late: Request | undefined;
    // The first version is still on its way when the person stops.
    await page.route(/\/reports$/, (route) => {
      if (late) return route.continue();
      late = route.request();
      return undefined;
    });
    await message(page).fill("Pierwsza wersja");
    await send(page).click();
    await dialog(page).getByRole("button", { name: "Przerwij" }).click();
    const second = await correct(page);
    expect(second.answer.replaced).toBe(true);

    const first = JSON.parse(/\{.*\}/.exec(late!.postData()!)![0]) as Report;
    expect(second.report.replaces).toEqual([first.id]);
    const arrived = await page.evaluate(
      async ([url, report]) => {
        const body = new FormData();
        body.append("report", report!);
        const response = await fetch(url!, { method: "POST", body, credentials: "omit" });
        return { status: response.status, answer: (await response.json()) as object };
      },
      [late!.url(), JSON.stringify(first)],
    );
    expect(arrived).toMatchObject({
      status: 200,
      answer: { number: second.answer.number, receipt: null },
    });
    expect(await moderator.has(first)).toBe(false);
  });

  test("leaves a version somebody has handled, and its link withdraws that one", async ({
    page,
    context,
    moderator,
  }) => {
    const first = await loseFirst(page);
    const panel = await moderator.page();
    await panel.goto(moderator.address(first.report));
    await panel.getByRole("button", { name: "Opublikuj na GitHubie" }).click();
    await expect.poll(() => onGitHub(first.answer.number)).toBeDefined();

    const second = await correct(page);
    expect(second.answer.replaced).toBe(false);
    const earlier = page.locator("[data-earlier]");
    await expect(earlier).toContainText("Wcześniejsza wersja też dotarła");
    expect(await moderator.has(second.report)).toBe(true);
    const opened = context.waitForEvent("page");
    await earlier.getByRole("link", { name: "Zobacz wcześniejszą wersję" }).click();
    const receipt = await opened;
    await expect(receipt.locator("h1")).toHaveText(first.answer.number);
    await receipt.getByLabel("Chcę na stałe usunąć to zgłoszenie").check();
    await receipt.getByRole("button", { name: "Wycofaj zgłoszenie" }).click();
    await expect(receipt.locator("h1")).toHaveText("Zgłoszenie wycofane");
    // The text on GitHub goes first.
    await expect.poll(() => moderator.has(first.report)).toBe(false);
    expect(await moderator.has(second.report)).toBe(true);
  });

  test("a repeat of it brings no links, and the text says what to do", async ({
    page,
    moderator,
  }) => {
    const first = await loseFirst(page);
    const panel = await moderator.page();
    await panel.goto(moderator.address(first.report));
    await panel.getByRole("button", { name: "Opublikuj na GitHubie" }).click();
    await expect.poll(() => onGitHub(first.answer.number)).toBeDefined();
    await message(page).fill("Druga wersja");
    await spoil(page, { loseAnswer: true });
    await send(page).click();
    await expect(number(page)).toBeVisible();
    const [second, repeat] = (await sentOver(page)).slice(-2);
    expect(repeat!.report).toEqual(second!.report);
    expect(repeat!.status).toBe(200);
    expect(repeat!.answer).toMatchObject({ replaced: false, earlier_receipt: null });
    const earlier = page.locator("[data-earlier]");
    await expect(earlier).toContainText("wyślij nowe zgłoszenie i podaj w nim poniższy numer");
    await expect(earlier.getByRole("link")).toHaveCount(0);
  });
});

test("an address without the person's marks is accepted as it is", async ({ page, moderator }) => {
  await openForm(page);
  await page.evaluate(() => {
    history.replaceState(null, "", "/users/77812/Ada-Kowalska");
    document.title = "Ada Kowalska (ada.kowalska@uczelnia.example)";
  });
  await dialog(page).getByRole("button", { name: "Zamknij" }).first().click();
  await page.locator(".sfb-open").click();
  await message(page).fill("Mój profil się nie wczytuje");
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const { report } = (await sentOver(page))[0]!;
  const panel = await moderator.page();
  await panel.goto(moderator.address(report));
  expect(await facts(panel)).toMatchObject({ Adres: report.page.url, Tytuł: report.page.title });
  expect(report.page.url).toMatch(/\/users\/\*\/\*$/);
  await expect(panel.locator(".rv-private")).not.toContainText(/kowalska|77812/i);
});

test("a filled trap looks like success and stores nothing", async ({ page, moderator }) => {
  await openForm(page);
  await message(page).fill("Kup teraz");
  await spoil(page, { report: { trap: "https://sklep.example" } });
  await send(page).click();
  await expect(number(page)).toHaveText(/^SF-\w{10}$/);
  await expect(page.locator("[data-private-link]")).toBeVisible();
  const [sent] = await sentOver(page);
  expect(sent!.status).toBe(201);
  expect(await moderator.has(sent!.report)).toBe(false);
});

test("the private link shows the report and withdraws it", async ({ page, context, moderator }) => {
  await openForm(page);
  await message(page).fill("Do wycofania");
  const row = await capture(page);
  await look(page, row);
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await send(page).click();
  await expect(number(page)).toBeVisible();
  const [sent] = await sentOver(page);
  const { report } = sent!;
  expect(await moderator.has(report)).toBe(true);

  const opened = context.waitForEvent("page");
  await dialog(page).getByRole("link", { name: "Zobacz swoje zgłoszenie" }).click();
  const receipt = await opened;
  await expect(receipt.locator("h1")).toHaveText(sent!.answer.number);
  expect(receipt.url()).not.toContain(sent!.answer.receipt);
  await receipt.getByLabel("Chcę na stałe usunąć to zgłoszenie").check();
  await receipt.getByRole("button", { name: "Wycofaj zgłoszenie" }).click();
  await expect(receipt.locator("h1")).toHaveText("Zgłoszenie wycofane");
  expect(await moderator.has(report)).toBe(false);
});
