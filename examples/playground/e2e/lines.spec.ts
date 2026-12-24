import { expect, test } from "@playwright/test";
import { FONTS, HOW_MANY, LINES, ODD_LINES, ORDINARY } from "../src/lines.ts";

/** Zooming in a browser: larger pixels, and a window that holds less. */
const ZOOMS = [1, 1.25, 1.5, 0.9];

test.beforeEach(({ page: _ }, { project }) => {
  test.skip(project.name.endsWith("phone"));
});

for (const [index, font] of Object.keys(FONTS).entries())
  test(`lines of text stay where the page has them: ${font}`, async ({ browser, baseURL }) => {
    test.setTimeout(90_000);
    // Every font with two zoom levels, so that all pairs of neighbours come up.
    for (const zoom of [ZOOMS[index % 4]!, ZOOMS[(index + 1) % 4]!]) {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 1250, height: 810 },
        deviceScaleFactor: zoom,
      });
      const page = await context.newPage();
      await page.goto(`/?page=lines&font=${encodeURIComponent(font)}`);
      await page.waitForFunction(() => "lines" in window);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const seen = (await page.screenshot()).toString("base64");
      const { picture, hidden } = await page.evaluate(() => window.lines.take());
      const wanted = await page.evaluate((file) => window.lines.rows(file), seen);
      const drawn = await page.evaluate((file) => window.lines.rows(file), picture);
      for (const [name, { covers }] of Object.entries(LINES)) {
        const where = `${name}, zoom ${zoom}`;
        const [page, copy] = [wanted[name]!, drawn[name]!];
        expect.soft(copy.length, `${where}: number of lines`).toBe(page.length);
        for (const [at, row] of page.entries()) {
          const own = copy[at];
          if (!own) break;
          const middle = (one: typeof row) => (one.top + one.bottom) / 2;
          expect
            .soft(Math.abs(middle(own) - middle(row)), `${where}: height of line ${at + 1}`)
            .toBeLessThan(covers ? 5 : 3);
          if (covers) continue;
          expect
            .soft(Math.abs(own.left - row.left), `${where}: start of line ${at + 1}`)
            .toBeLessThan(2.5);
          expect
            .soft(Math.abs(own.right - row.right), `${where}: end of line ${at + 1}`)
            .toBeLessThan(4);
        }
      }
      // Only what had to be covered is: no line was given up because it could not be placed.
      const due = Object.values(LINES).reduce((sum, { covers = 0 }) => sum + covers, 0);
      expect.soft(hidden, `covers, zoom ${zoom}`).toBe(due);
      await context.close();
    }
  });

for (const [name, { covers = 0, inFirefox = 0 }] of Object.entries(ORDINARY))
  test(`only what has to be covered is: ${name}`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1250, height: 810 });
    await page.goto(`/?page=lines&ordinary=${encodeURIComponent(name)}`);
    await page.waitForFunction(() => "lines" in window);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const seen = (await page.screenshot()).toString("base64");
    const { picture, hidden } = await page.evaluate(() => window.lines.take());
    const wanted = await page.evaluate((file) => window.lines.rows(file), seen);
    const drawn = await page.evaluate((file) => window.lines.rows(file), picture);
    // A paragraph that was given up would count as one more, and be a single high row.
    const wholly = browserName === "firefox" ? inFirefox : 0;
    expect(hidden - covers * HOW_MANY).toBeGreaterThanOrEqual(0);
    expect(hidden - covers * HOW_MANY).toBeLessThanOrEqual(wholly);
    if (wholly) return;
    const middle = ({ top, bottom }: { top: number; bottom: number }) => (top + bottom) / 2;
    for (const [paragraph, rows] of Object.entries(wanted))
      for (const row of drawn[paragraph]!)
        expect
          .soft(
            Math.min(...rows.map((one) => Math.abs(middle(one) - middle(row)))),
            `paragraph ${paragraph}: every line of the copy is one of the page`,
          )
          .toBeLessThan(5);
  });

test("lines that cannot be repeated are covered, never shown in another place", async ({
  browser,
  baseURL,
}) => {
  for (const zoom of [1, 1.5]) {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1250, height: 810 },
      deviceScaleFactor: zoom,
    });
    const page = await context.newPage();
    await page.goto("/?page=lines&odd");
    await page.waitForFunction(() => "lines" in window);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const seen = (await page.screenshot()).toString("base64");
    const { picture } = await page.evaluate(() => window.lines.take());
    const wanted = await page.evaluate((file) => window.lines.rows(file), seen);
    const drawn = await page.evaluate((file) => window.lines.rows(file), picture);
    for (const name of Object.keys(ODD_LINES)) {
      const [lines, copy] = [wanted[name]!, drawn[name]!];
      const where = `${name}, zoom ${zoom}`;
      expect(lines.length, where).toBeGreaterThan(0);
      const middle = ({ top, bottom }: { top: number; bottom: number }) => (top + bottom) / 2;
      const inside = (at: number, rows: typeof lines) =>
        rows.some(({ top, bottom }) => at >= top - 3 && at <= bottom + 3);
      // Small print above a word is centred over it only on the page, and covered with it.
      const small = ({ top, bottom }: { top: number; bottom: number }) => bottom - top < 7;
      for (const [at, row] of lines.entries())
        expect
          .soft(small(row) || inside(middle(row), copy), `${where}: line ${at + 1} is there`)
          .toBe(true);
      for (const [at, row] of copy.entries())
        expect
          .soft(
            small(row) || row.bottom - row.top > 60 || inside(middle(row), lines),
            `${where}: row ${at + 1} of the copy is where the page has a line`,
          )
          .toBe(true);
      // Nobody can say which column or which side of the text a cover would be on.
      if (name === "columns" || name === "from top to bottom")
        expect.soft(copy.length, `${where}: one cover`).toBe(1);
    }
    await context.close();
  }
});
