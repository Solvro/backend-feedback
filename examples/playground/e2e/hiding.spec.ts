import { expect, test } from "@playwright/test";
import { READABLE, SECRETS, WAYS, type Group } from "../src/ways.ts";

// The size of the window changes nothing about these rules.
test.beforeEach(async ({ page }, { project }) => {
  test.skip(project.name.endsWith("phone"));
  await page.goto("/?page=ways");
  await page.waitForFunction(() => "ways" in window);
});

/** So many ways in one test. Each takes two pictures, over a second on a slow machine. */
const AT_ONCE = 12;
const parts = (Object.keys(WAYS) as Group[]).flatMap((group) => {
  const ways = Object.entries(WAYS[group]);
  return Array.from({ length: Math.ceil(ways.length / AT_ONCE) }, (_, at) => ({
    group,
    from: at * AT_ONCE + 1,
    ways: ways.slice(at * AT_ONCE, (at + 1) * AT_ONCE),
  }));
});

for (const { group, from, ways } of parts)
  test(`nothing leaks: ${group}, from ${from}`, async ({ page }) => {
    test.setTimeout(60_000);
    for (const [name, way] of ways) {
      const { same, a, b } = await page.evaluate(([of, which]) => window.ways.compare(of, which), [
        group,
        name,
      ] as const);
      expect.soft(same, `${name}: the picture depends on the secret`).toBe(true);
      const { word, user, domain, number } = SECRETS.a;
      for (const secret of [word, user, domain, number.join("")])
        // Hidden by the page and drawn as hidden: then the pixels decide.
        if (group !== "hidden" || way.hidden === "some")
          expect.soft(a.source.includes(secret), `${name}: "${secret}" was drawn`).toBe(false);
      expect.soft(way.named || a.words === b.words, `${name}: the words for a place`).toBe(true);
      expect.soft(a.hidden, `${name}: the same count for both`).toBe(b.hidden);
      if (way.hidden === "some" || group === "split")
        expect.soft(a.hidden, `${name}: the cover is counted`).toBeGreaterThan(0);
      for (const text of ["Początek", "Koniec strony", ...(way.shows ?? [])])
        expect.soft(a.source.includes(text), `${name}: "${text}" stays readable`).toBe(true);
    }
  });

test("what is not hidden stays readable", async ({ page }) => {
  for (const [name, { shows }] of Object.entries(READABLE)) {
    const { source, hidden } = await page.evaluate((which) => window.ways.read(which), name);
    expect.soft(hidden, `${name}: nothing was covered`).toBe(0);
    for (const text of shows)
      expect.soft(source.includes(text), `${name}: "${text}" stays readable`).toBe(true);
  }
});

test("a page that leaves its dark colours to the browser stays readable", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addStyleTag({
    content:
      ":root { color-scheme: light dark } :root, body { background: none !important; color: canvastext }",
  });
  // This one sets no colours of its own.
  const name = "wide gaps";
  const { shows } = READABLE[name]!;
  const { source, hidden } = await page.evaluate((which) => window.ways.read(which), name);
  expect(hidden, "nothing was covered").toBe(0);
  for (const text of shows) expect(source).toContain(text);
});
