import assert from "node:assert/strict";
import { test } from "node:test";
import { pluralForm, tn } from "../src/counted.ts";
import { addMessages, setLocale, t } from "../src/i18n.ts";
import { core } from "../src/locales/core.ts";
import { ui } from "../src/locales/ui.ts";

const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

for (const [name, messages] of Object.entries({ core, ui })) {
  test(`${name}: Polish and English have the same messages and placeholders`, () => {
    const pl: Record<string, string> = messages.pl;
    const en: Record<string, string> = messages.en;
    assert.deepEqual(Object.keys(pl).sort(), Object.keys(en).sort());
    for (const key of Object.keys(pl)) {
      assert.ok(pl[key]?.trim(), `pl ${key} is empty`);
      assert.ok(en[key]?.trim(), `en ${key} is empty`);
      assert.deepEqual(placeholders(pl[key] ?? ""), placeholders(en[key] ?? ""), key);
    }
  });

  test(`${name}: counted messages have every plural form`, () => {
    const keys = Object.keys(messages.pl);
    const counted = new Set(keys.flatMap((key) => /^(.*)\.(one|few|many)$/.exec(key)?.[1] ?? []));
    for (const key of counted)
      for (const form of ["one", "few", "many"])
        assert.ok(keys.includes(`${key}.${form}`), `${key}.${form} is missing`);
  });
}

test("the launcher's and the interface's messages do not overlap", () => {
  const shared = Object.keys(core.pl).filter((key) => key in ui.pl);
  assert.deepEqual(shared, []);
});

test("Polish is the default and counts with three plural forms", () => {
  addMessages(ui);
  assert.equal(setLocale(undefined), "pl");
  assert.equal(t("kind.bug"), "Błąd");
  assert.deepEqual(
    [1, 2, 4, 5, 12, 22, 25, 112].map((count) => pluralForm(count, "pl")),
    ["one", "few", "few", "many", "many", "few", "many", "many"],
  );
  assert.equal(tn("picture.hidden", 1), "Zakryto 1 miejsce");
  assert.equal(tn("picture.hidden", 3), "Zakryto 3 miejsca");
  assert.equal(tn("picture.hidden", 8), "Zakryto 8 miejsc");
});

test("English is available, and an unknown language falls back to Polish", () => {
  assert.equal(setLocale("en"), "en");
  assert.equal(t("kind.bug"), "Bug");
  assert.equal(tn("picture.hidden", 1), "1 place covered");
  assert.equal(tn("picture.hidden", 5), "5 places covered");
  assert.equal(setLocale("de" as "en"), "pl");
});

test("a missing text shows its key, never the other language", () => {
  setLocale("pl");
  assert.equal(t("no.such.text" as "kind.bug"), "no.such.text");
});
