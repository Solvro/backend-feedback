import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_CODES, SERVICE_CODES } from "../src/errors.ts";
import { hasMessage } from "../src/counted.ts";
import { addMessages, setLocale } from "../src/i18n.ts";
import { ui } from "../src/locales/ui.ts";
import { describeProblem, waitInWords } from "../src/messages.ts";
import { SITUATIONS } from "../src/mock.ts";

addMessages(ui);

for (const language of ["pl", "en"] as const)
  test(`every code has its own text in ${language}`, () => {
    setLocale(language);
    for (const code of [...SERVICE_CODES, ...BROWSER_CODES]) {
      assert.ok(hasMessage(`error.${code}`), code);
      const text = describeProblem({ code, limit: 4, name: "a.heic", over: 3, retryAfter: 600 });
      assert.doesNotMatch(text, /[{}]|\b[45]\d\d\b|error\./, code);
    }
  });

test("every code can be triggered in the mock", () => {
  for (const code of [...SERVICE_CODES, ...BROWSER_CODES])
    assert.ok((SITUATIONS as readonly string[]).includes(code), code);
});

test("an unknown code gets a general message for its group, in the right language", () => {
  setLocale("pl");
  assert.equal(
    describeProblem({ code: "sun_in_retrograde", status: 422 }),
    ui.pl["error.other.refused"],
  );
  assert.equal(describeProblem({ code: "x", status: 599 }), ui.pl["error.other.failed"]);
  assert.equal(describeProblem({ code: "x" }), ui.pl["error.other.failed"]);
});

test("waiting time in words", () => {
  setLocale("pl");
  assert.deepEqual([undefined, 5, 61, 600, 1320, 3600, 7200, 18000].map(waitInWords), [
    "później",
    "za około minutę",
    "za około 2 minuty",
    "za około 10 minut",
    "za około 22 minuty",
    "za około godzinę",
    "za około 2 godziny",
    "za około 5 godzin",
  ]);
});

test("ad blockers are mentioned only when it happens again", () => {
  setLocale("pl");
  assert.doesNotMatch(describeProblem({ code: "unreachable" }), /reklam/);
  assert.match(describeProblem({ code: "unreachable", again: true }), /reklam/);
  assert.equal(describeProblem({ code: "busy", again: true }), describeProblem({ code: "busy" }));
});
