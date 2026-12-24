import { expect, test } from "@playwright/test";
import {
  capture,
  dialog,
  fits,
  launcher,
  look,
  message,
  noProblems,
  open,
  send,
  sentReport,
  TEXT,
} from "./tools.ts";

test("a reviewed preview says before sending that a moderator looks first", async ({ page }) => {
  await open(page, "situation=preview_reviewed&delay=20");
  await expect(dialog(page)).toContainText("Podgląd zmian nr 12");
  await expect(dialog(page)).toContainText("To zgłoszenie najpierw sprawdzi moderator");
  await expect(dialog(page)).toContainText("Zespół najpierw sprawdzi zgłoszenie");
  await expect(dialog(page).getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/Solvro/web-testownik/pull/12",
  );
});

test("a direct preview says that the text is public at once, unless it waits", async ({ page }) => {
  await open(page, "situation=preview_direct&delay=20");
  const now = "od razu pojawi się jako publiczny komentarz";
  await expect(dialog(page)).toContainText(now);
  await expect(dialog(page)).toContainText("od razu zobaczy każdy na publicznym GitHubie");
  await expect(dialog(page)).not.toContainText("najpierw sprawdzi");
  await noProblems(page);
  await fits(page);

  await message(page).fill("Napisz na ada@uczelnia.example");
  await expect(dialog(page)).toContainText("z adresem lub długim numerem najpierw sprawdzi");
  await expect(dialog(page)).not.toContainText("od razu");
  await message(page).fill(TEXT);
  await expect(dialog(page)).toContainText(now);

  const row = await capture(page);
  await expect(dialog(page)).toContainText("Zgłoszenie z obrazem najpierw sprawdzi moderator");
  await expect(dialog(page)).not.toContainText("od razu");
  await look(page, row);
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await dialog(page).getByRole("button", { name: "Usuń obraz 1" }).click();
  await expect(dialog(page)).toContainText(now);

  await send(page).click();
  const { answer } = await sentReport(page);
  expect(answer.state).toBe("publishing");
  await expect(dialog(page)).toContainText("wkrótce pojawi się na GitHubie jako komentarz");
});

test("when the service does not tell its rules, nothing is promised", async ({ page }) => {
  await open(page, "situation=offline&delay=20");
  await expect(dialog(page)).toContainText("mogą trafić na publiczny GitHub");
  await expect(dialog(page)).not.toContainText("najpierw sprawdzi");
});

test("the private link is on the confirmation, and nowhere else", async ({ page }) => {
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  await send(page).click();
  const { answer } = await sentReport(page);
  const link = dialog(page).getByRole("link", { name: "Zobacz swoje zgłoszenie" });
  await expect(link).toHaveAttribute("href", `https://feedback.invalid/r#${answer.receipt}`);
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(dialog(page)).toContainText("może jednak zostać w historii zmian");
  await noProblems(page);
  await fits(page);

  // The application learns the number only, and nothing is kept in the browser.
  const elsewhere = () =>
    page.evaluate(() =>
      JSON.stringify([window.playground.sent, { ...sessionStorage }, { ...localStorage }]),
    );
  expect(await elsewhere()).not.toContain(answer.receipt);
  await page.keyboard.press("Escape");
  await launcher(page).click();
  await expect(message(page)).toHaveValue("");
  expect(await dialog(page).evaluate((root) => root.innerHTML)).not.toContain(answer.receipt);
  expect(await elsewhere()).not.toContain(answer.receipt);
});

test("the link can be copied, also when the browser does not allow it", async ({ page }) => {
  await page.addInitScript(() => {
    const written: string[] = [];
    Object.assign(window, { written, refuse: false });
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) =>
          (window as unknown as { refuse: boolean }).refuse
            ? Promise.reject(Error("no"))
            : Promise.resolve(void written.push(text)),
      },
    });
  });
  await open(page, "delay=20");
  await message(page).fill(TEXT);
  await send(page).click();
  const { answer } = await sentReport(page);
  const address = `https://feedback.invalid/r#${answer.receipt}`;
  const copy = dialog(page).getByRole("button", { name: "Kopiuj link" });
  await page.evaluate(() => Object.assign(window, { refuse: true }));
  await copy.click();
  const field = dialog(page).getByRole("textbox", { name: "Prywatny link" });
  await expect(field).toHaveValue(address);
  await expect(field).toBeFocused();
  expect(
    await field.evaluate((input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!),
  ).toBe(address.length);
  await noProblems(page);
  await fits(page);
  await page.evaluate(() => Object.assign(window, { refuse: false }));
  await copy.click();
  await expect(dialog(page).getByRole("button", { name: "Skopiowano" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { written: string[] }).written)).toEqual([
    address,
  ]);
});

for (const situation of ["preview_unknown", "github_unavailable"])
  test(`${situation}: the badge shows only the number and the form works`, async ({ page }) => {
    await open(page, `situation=${situation}&delay=20`);
    await expect(dialog(page)).toContainText("Podgląd zmian nr 12");
    await expect(dialog(page).getByRole("link")).toHaveCount(0);
    await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  });

test("no preview, no notice", async ({ page }) => {
  await open(page, "delay=20");
  await page.waitForTimeout(200);
  await expect(dialog(page)).not.toContainText("Podgląd zmian");
});

test("the application gets the number and the state, nothing else", async ({ page }) => {
  await open(page, "delay=20");
  await page.evaluate(() => {
    const told: unknown[] = [];
    Object.assign(window, { told });
    window.playground.setOptions({ onSent: (result) => void told.push(result), theme: "light" });
  });
  await message(page).fill(TEXT);
  await send(page).click();
  const { answer } = await sentReport(page);
  expect(await page.evaluate(() => (window as unknown as { told: unknown }).told)).toEqual([
    { number: answer.number, state: "received" },
  ]);
});
