import { expect, test } from "@playwright/test";
import { dialog, message, open, send, sentReport, TEXT, visit } from "./tools.ts";

test("host off: no switch and no details", async ({ page }) => {
  await open(page, "details=off&person=nobody");
  await expect(dialog(page).getByRole("switch")).toHaveCount(0);
  await message(page).fill(TEXT);
  await send(page).click();
  const { report } = await sentReport(page);
  expect(report).not.toHaveProperty("details");
  expect(report).not.toHaveProperty("person");
});

test("host on, person does nothing: nothing extra leaves the browser", async ({ page }) => {
  await open(page);
  await message(page).fill(TEXT);
  await dialog(page).getByRole("button", { name: "Zobacz, co wyślemy" }).click();
  await send(page).click();
  await sentReport(page);
  const bodies = await page.evaluate(() => JSON.stringify(window.playground.mock.requests));
  expect(bodies).not.toMatch(/Ada|Kowalska|uczelnia\.example|u-42|details|browser/);
});

test("what is shown equals what is sent, and planted secrets are in neither", async ({ page }) => {
  await page.goto("about:blank");
  await page.route("**/ref", (route) =>
    route.fulfill({ contentType: "text/html", body: '<a href="/?x=1">dalej</a>' }),
  );
  await page.goto("/ref");
  await page.getByRole("link").click();
  await page.waitForLoadState("load");
  expect(await page.evaluate(() => document.referrer)).toContain("/ref");
  await page.evaluate(() => {
    console.error(
      "Load https://api.example/me?code=TAJNE1 failed for zenon@example.com password=TAJNE2",
      new Error("token: TAJNE3"),
    );
    setTimeout(() => {
      throw new Error("Nie ma pytania 7");
    });
  });
  await page.locator(".sfb-open").click();
  await message(page).fill(TEXT);
  await dialog(page).getByRole("switch").last().click();
  await dialog(page).getByRole("button", { name: "Zobacz, co wyślemy" }).click();
  const shown = await dialog(page).locator("[data-details] dl").innerText();
  await send(page).click();
  const { report } = await sentReport(page);
  const details = report.details!;
  expect(Object.keys(details).sort()).toEqual(
    [
      "browser",
      "errors",
      "language",
      "online",
      "pixel_density",
      "system",
      "values",
      "window",
    ].sort(),
  );
  expect(details.errors).toHaveLength(2);
  expect(details.errors![0]!.message).toContain("[usunięto]");
  const leaves = (value: unknown): string[] =>
    value && typeof value === "object"
      ? Object.values(value).flatMap(leaves)
      : [typeof value === "boolean" ? (value ? "tak" : "nie") : String(value)];
  const flat = shown.replace(/\s+/g, " ");
  for (const leaf of leaves(details)) expect(flat).toContain(leaf.replace(/\s+/g, " "));
  const all = JSON.stringify(report) + shown;
  expect(all).not.toMatch(/TAJNE|zenon@|\/ref|code=/);
});

test("the person goes along only after they switch it on, and a question asks for it", async ({
  page,
}) => {
  await open(page);
  await expect(dialog(page)).not.toContainText("nie będziemy mogli odpowiedzieć");
  await dialog(page).getByRole("radio", { name: "Pytanie" }).click();
  await expect(dialog(page)).toContainText("Bez e-maila nie będziemy mogli odpowiedzieć");
  await dialog(page)
    .getByRole("switch", { name: /Dołącz imię i e-mail \(Ada Kowalska/ })
    .click();
  await expect(dialog(page)).not.toContainText("nie będziemy mogli odpowiedzieć");
  await message(page).fill(TEXT);
  await send(page).click();
  expect((await sentReport(page)).report.person).toEqual({
    id: "u-42",
    name: "Ada Kowalska",
    email: "ada.kowalska@uczelnia.example",
  });
});

test("a query and a fragment of the page never leave the browser", async ({ page }) => {
  await visit(page, "code=TAJNE&delay=20#TAJNE");
  await page.locator(".sfb-open").click();
  await message(page).fill(TEXT);
  await send(page).click();
  expect(JSON.stringify((await sentReport(page)).report)).not.toContain("TAJNE");
});
