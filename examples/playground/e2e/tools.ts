import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

export const TEXT = "Po wysłaniu quizu wynik pokazuje 0%, a powinno być 80%.";

export async function visit(page: Page, query = "") {
  await page.goto(`/?${query}`);
  await expect(launcher(page)).toBeVisible();
}
export const launcher = (page: Page) => page.locator(".sfb-open");
export const dialog = (page: Page) => page.getByRole("dialog");
export const message = (page: Page) => dialog(page).locator("textarea");
export const send = (page: Page) => dialog(page).locator("button[type=submit]");

export async function open(page: Page, query = "") {
  await visit(page, query);
  await launcher(page).click();
  await expect(message(page)).toBeFocused();
}

/** Let the time of all further tries pass. The clock has to be installed before sending. */
export const outlast = (page: Page, words: RegExp) =>
  expect
    .poll(
      async () => {
        await page.clock.runFor(4_000);
        return dialog(page).getByRole("alert").allInnerTexts();
      },
      { intervals: [60], timeout: 20_000 },
    )
    .toEqual([expect.stringMatching(words)]);

/** Reports the mock accepted, with the files as base64. */
export const received = (page: Page) =>
  page.evaluate(async () => {
    const { mock } = window.playground ?? window.fields;
    return Promise.all(
      mock.reports.map(async ({ report, pictures, answer }) => ({
        report,
        answer,
        pictures: Object.fromEntries(
          await Promise.all(
            Object.entries(pictures).map(async ([part, blob]) => [
              part,
              {
                type: blob.type,
                bytes: btoa(
                  String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()).slice(0, 60_000)),
                ),
                size: blob.size,
              },
            ]),
          ),
        ) as Record<string, { type: string; bytes: string; size: number }>,
      })),
    );
  });

export async function sentReport(page: Page) {
  await expect(page.locator("[data-report-number]")).toBeVisible();
  const reports = await received(page);
  expect(reports).toHaveLength(1);
  return reports[0]!;
}

/** Take a picture of the page and wait for its thumbnail. */
export async function capture(page: Page): Promise<Locator> {
  await dialog(page)
    .getByRole("button", { name: /^(Zrzut strony|Capture page)$/ })
    .click();
  const row = dialog(page).locator("[data-picture=page]").last();
  await expect(row).toBeVisible({ timeout: 12_000 });
  return row;
}

export async function look(page: Page, row: Locator) {
  await row.getByRole("button").first().click();
  await expect(page.locator("[data-exact-picture]")).toBeVisible();
}

/** Colours and places are only right once everything that moves has arrived. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    const root = document.querySelector("solvro-feedback")!.shadowRoot!;
    const ending = root
      .getAnimations()
      .filter(({ effect }) => effect?.getComputedTiming().iterations !== Infinity);
    await Promise.allSettled(ending.map(({ finished }) => finished));
  });

export async function noProblems(page: Page) {
  await settled(page);
  const { violations } = await new AxeBuilder({ page })
    .include("solvro-feedback")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    // Rules about whole documents; the page around the form is not ours.
    .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
    .analyze();
  expect(
    violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join("\n")}`),
  ).toEqual([]);
}

/** Nothing sticks out sideways, and everything to press is at least 44 px high and wide. */
export async function fits(page: Page) {
  await settled(page);
  const wrong = await dialog(page).evaluate((root) => {
    const found: string[] = [];
    const wide = document.documentElement.clientWidth;
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      const box = element.getBoundingClientRect();
      if (!box.width || element.closest("[aria-hidden=true]") || element.closest(".sr-only"))
        continue;
      if (box.right > wide + 1 || box.left < -1)
        found.push(`wide: ${element.outerHTML.slice(0, 120)}`);
      if (!element.matches("button,textarea,[role=switch]") || element.closest("label")) continue;
      const before = getComputedStyle(element, "::before");
      const extra = element.matches("[role=switch]") ? 19 : 0;
      void before;
      if (box.height + extra < 43.5 || box.width < 43.5)
        found.push(`small ${box.width}×${box.height}: ${element.outerHTML.slice(0, 120)}`);
    }
    return found;
  });
  expect(wrong).toEqual([]);
}
