import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { dialog, launcher, message, send, TEXT } from "./tools.ts";

/** The script-tag build, so `pnpm build` has to run first. */
const built = new URL("../../../packages/feedback/dist/script/", import.meta.url);
const PAGE = `<!doctype html><html lang="pl"><title>Zwykła strona</title><link rel="icon" href="data:,"><h1>Zwykła strona</h1>
<p>jan@uczelnia.example</p>
<script type="module" src="/f/solvro-feedback.js" data-service="http://service.test" data-app="key"></script>`;
const POLICY =
  "default-src 'none'; script-src 'self'; img-src blob: data:; connect-src http://service.test; require-trusted-types-for 'script'";

/** A plain page on another address, with the built files next to it. */
async function serve(page: Page) {
  await page.route("http://plain.test/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        headers: { "content-security-policy": POLICY },
        body: PAGE,
      });
    if (!pathname.startsWith("/f/")) return route.fulfill({ status: 204 });
    const body = await readFile(new URL(basename(pathname), built));
    return route.fulfill({ contentType: "text/javascript", body });
  });
}

test("one script tag works on a plain page: http, no bundler and a strict policy with Trusted Types", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (entry) => {
    if (entry.type() === "error") errors.push(entry.text());
  });
  await serve(page);
  const headers = { "access-control-allow-origin": "*" };
  let sent = "";
  await page.route("http://service.test/api/v1/apps/key/**", (route) => {
    const request = route.request();
    if (request.method() !== "POST")
      return route.fulfill({ status: 503, headers, json: { code: "busy", detail: "" } });
    sent = request.postDataBuffer()?.toString("latin1") ?? "";
    const json = { number: "SF-7K3QM2XA9D", state: "received", public_url: null };
    return route.fulfill({ status: 201, headers, json });
  });

  await page.goto("http://plain.test/");
  await launcher(page).click();
  await message(page).fill(TEXT);
  await dialog(page).getByRole("button", { name: "Zrzut strony" }).click();
  await dialog(page).locator("[data-picture] button").first().click();
  await dialog(page).getByRole("button", { name: "Wygląda dobrze" }).click();
  await send(page).click();
  await expect(dialog(page).locator("[data-report-number]")).toHaveText("SF-7K3QM2XA9D");
  expect(sent).toMatch(
    /"id":"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"/,
  );
  expect(sent).toContain('name="p1"');
  // The unanswered settings are the browser's own message about a 503, not a fault of ours.
  expect(errors.filter((text) => !text.includes("503"))).toEqual([]);
});

test("setPerson() tells the tag's widget who is signed in", async ({ page }) => {
  await serve(page);
  await page.route("http://service.test/**", (route) => route.fulfill({ status: 503 }));
  await page.goto("http://plain.test/");
  await launcher(page).click();
  const text = message(page);
  const signIn = (person: object | null) =>
    page.evaluate(
      (value) =>
        (
          window as unknown as { SolvroFeedback: { setPerson(person: object | null): void } }
        ).SolvroFeedback.setPerson(value),
      person,
    );
  await expect(dialog(page).getByRole("switch")).toHaveCount(0);
  await text.fill(TEXT);
  await signIn({ id: "u-42", name: "Ada Kowalska" });
  await expect(dialog(page).getByRole("switch")).toHaveCount(1);
  await expect(dialog(page)).toContainText("Ada Kowalska");
  await expect(text).toHaveValue(TEXT);
  await signIn(null);
  await expect(text).toHaveValue("");
  expect(await page.evaluate(() => Object.values(sessionStorage).join())).not.toContain(TEXT);
});
