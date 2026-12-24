import type { Page } from "@playwright/test";
import { dialog, message, send } from "../e2e/tools.ts";
import { expect, onGitHub, openForm, sentOver, test } from "./tools.ts";

const TITLE = "Wyniki quizu z podziałem na działy";
const NOW = "od razu pojawi się jako publiczny komentarz";
const finish = async (page: Page) => {
  await send(page).click();
  await expect(page.locator("[data-report-number]")).toBeVisible();
  return (await sentOver(page)).at(-1)!;
};

test("a preview whose reports are checked first", async ({ page, moderator }) => {
  await openForm(page, { host: "pr-12" });
  await expect(dialog(page)).toContainText("Podgląd zmian nr 12");
  await expect(dialog(page)).toContainText("To zgłoszenie najpierw sprawdzi moderator");
  const link = dialog(page).getByRole("link", { name: TITLE });
  await expect(link).toHaveAttribute("href", "https://github.com/Solvro/example/pull/12");
  await message(page).fill("Brakuje legendy wykresu");
  const { report, answer } = await finish(page);
  expect(answer.state).toBe("received");
  await expect(dialog(page)).toContainText("Zespół je przeczyta");
  const panel = await moderator.page();
  await panel.goto(moderator.address(report));
  await expect(panel.locator(".rv-facts")).toContainText("Podgląd pull requesta #12");
});

test("a direct preview: the comment appears, and the private link removes it", async ({
  page,
  context,
}) => {
  await openForm(page, { app: "direct", host: "now-12" });
  await expect(dialog(page)).toContainText(NOW);
  await message(page).fill("Brakuje legendy wykresu");
  const { answer } = await finish(page);
  expect(answer.state).toBe("publishing");
  await expect(dialog(page)).toContainText("wkrótce pojawi się na GitHubie jako komentarz");
  await expect.poll(() => onGitHub(answer.number)).toMatchObject({ number: 12 });
  expect((await onGitHub(answer.number))!.body).toContain("Brakuje legendy wykresu");

  const opened = context.waitForEvent("page");
  await dialog(page).getByRole("link", { name: "Zobacz swoje zgłoszenie" }).click();
  const receipt = await opened;
  await expect(receipt.getByRole("link", { name: "Zobacz na GitHubie" })).toBeVisible();
  await receipt.getByLabel("Chcę na stałe usunąć to zgłoszenie").check();
  await receipt.getByRole("button", { name: "Wycofaj zgłoszenie" }).click();
  await expect(receipt.locator("h1")).toHaveText("Zgłoszenie wycofane");
  await expect.poll(() => onGitHub(answer.number)).toBeUndefined();
});

test("a direct preview: what the widget calls checked is never published at once", async ({
  page,
}) => {
  await openForm(page, { app: "direct", host: "now-12" });
  await expect(dialog(page)).toContainText(NOW);
  for (const text of [
    "Napisz na ada@uczelnia.example",
    "Mój indeks to 261234",
    "Tak jak na www.pwr",
  ]) {
    await message(page).fill(text);
    await expect(dialog(page)).toContainText("z adresem lub długim numerem najpierw sprawdzi");
    expect((await finish(page)).answer.state).toBe("received");
    await expect(dialog(page)).toContainText("Zespół je przeczyta");
    await dialog(page).getByRole("button", { name: "Zamknij" }).last().click();
    await page.locator(".sfb-open").click();
  }
});

test("a closed pull request: nothing is promised", async ({ page }) => {
  await openForm(page, { app: "direct", host: "now-14" });
  await expect(dialog(page).getByRole("link", { name: TITLE })).toBeVisible();
  await expect(dialog(page)).toContainText("To zgłoszenie najpierw sprawdzi moderator");
  await message(page).fill("Brakuje legendy wykresu");
  expect((await finish(page)).answer.state).toBe("received");
  await expect(dialog(page)).toContainText("Zespół je przeczyta");
});

for (const [name, pull, status] of [
  ["preview_unknown", 99, 404],
  ["github_unavailable", 13, 503],
] as const)
  test(`${name}: only the number is shown, and the report is sent`, async ({ page }) => {
    const answer = page.waitForResponse(/\/preview$/);
    await openForm(page, { host: `pr-${pull}` });
    expect((await answer).status()).toBe(status);
    expect(await (await answer).json()).toMatchObject({ code: name });
    await expect(dialog(page)).toContainText(`Podgląd zmian nr ${pull}`);
    await expect(dialog(page).getByRole("link")).toHaveCount(0);
    await expect(dialog(page).getByRole("alert")).toHaveCount(0);
    await message(page).fill("Brakuje legendy wykresu");
    expect((await finish(page)).status).toBe(201);
  });

test("a direct preview: the service may still keep a text, and the confirmation says so", async ({
  page,
}) => {
  await openForm(page, { app: "direct", host: "now-12" });
  // The form does not know every ending of an address, the service does.
  await message(page).fill("Porównajcie z example.pl");
  await expect(dialog(page)).toContainText(NOW);
  expect((await finish(page)).answer.state).toBe("received");
  await expect(dialog(page)).toContainText("Zespół je przeczyta");
});
