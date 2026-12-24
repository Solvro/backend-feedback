import assert from "node:assert/strict";
import { test } from "node:test";
import { BREAK, coverText, findSensitive, LINE, personPatterns } from "../src/picture/sensitive.ts";

const cover = (text: string, person: Parameters<typeof personPatterns>[0] = null) =>
  coverText(text, personPatterns(person), "■");

test("email addresses are covered, also unusual ones", () => {
  assert.equal(cover("Napisz do jan.kowalski@uczelnia.example w sprawie"), "Napisz do ■ w sprawie");
  assert.equal(cover("(ada@example.com), Ewa <ewa+x@a-b.pl>"), "(■), Ewa <■>");
  assert.equal(cover("jan@localhost"), "■");
  assert.equal(cover("jan (at) uczelnia.example"), "■");
  assert.equal(cover("jan\u200b@uczelnia\u00ad.example"), "■");
  assert.equal(cover("Napisz @octocat"), "Napisz @octocat");
  // As it stands in the address of a page.
  assert.equal(cover("/u/jan%40uczelnia.example"), "■");
  assert.equal(cover("jan%2540uczelnia.example"), "■");
  assert.equal(cover("Zniżka 40%40 zł"), "Zniżka 40%40 zł");
});

test("runs of 5 or more digits are covered, with spaces and hyphens between", () => {
  assert.equal(cover("Indeks 266123."), "Indeks ■.");
  assert.equal(cover("tel. +48 600 100 200"), "tel. ■");
  assert.equal(cover("tel. 71-000-00-00"), "tel. ■");
  assert.equal(cover("tel. (71) 000 00 00"), "tel. ■");
  assert.equal(cover("tel. 600.100.200"), "tel. ■");
  assert.equal(cover("12\u00a0345"), "■");
  assert.equal(cover("PESEL ٤٤٠٥١٤٠١٣٥٩"), "PESEL ■");
  assert.equal(cover("1234 pytań, 95% z 40"), "1234 pytań, 95% z 40");
  assert.equal(cover("Indeks 261.847."), "Indeks ■.");
  assert.equal(cover(`Indeks 261.${LINE}847`), "Indeks ■");
  for (const text of ["12.500 zł", "1.261.8", "wersja 24.12.0", "261.84"])
    assert.equal(cover(text), text);
});

test("dates stay readable, but do not hide what is next to them", () => {
  for (const text of [
    "24.12.2026",
    "2026-12-24",
    "od 1.10.2026 do 15.02.2027",
    "2026-12-24 14:30",
    "24.12.2026-26.12.2026",
  ])
    assert.equal(cover(text), text);
  assert.equal(cover("2026-12-24 266123"), "2026-12-24 ■");
  assert.equal(cover("2026-12-24-55"), "■");
  assert.equal(cover("2026-99-24"), "■");
});

test("the person's own name, email and ID are covered in any case and spelling", () => {
  const person = { id: "42", name: "Żaneta Łoś-Kowalska", email: "ada@uczelnia.example" };
  assert.equal(cover("Cześć, Żaneta!", person), "Cześć, ■!");
  assert.equal(cover("ŁOŚ zaneta", person), "■");
  assert.equal(cover("Żaneta i Łoś", person), "■ i ■");
  assert.equal(cover("Z\u0307aneta", person), "■");
  assert.equal(cover("konto 42, pytań 420 i 142", person), "konto ■, pytań 420 i 142");
  assert.equal(cover("Zanetation", person), "Zanetation");
  for (const id of ["u-42", "a.b+c", "x/[y](z)", "^$|{1}*?\\"])
    assert.equal(cover(`konto ${id}.`, { id }), "konto ■.", id);
});

test("grades and page numbers are no secret, a number in groups is", () => {
  for (const text of ["Oceny: 5 4 3 5 4", "1 2 3 4 5 6 7", "8 9 10 11 12"])
    assert.equal(cover(text), text);
  assert.equal(cover("261 847"), "■");
  assert.equal(cover("26 18 47"), "■");
  assert.equal(cover("2-6-1-8-4-7"), "■");
});

test("a value goes on after a line break or an indented line", () => {
  assert.equal(cover(`jan.kowal@${LINE}uczelnia.example`), "■");
  assert.equal(cover(`jan.kowal${LINE}@uczelnia.example`), "■");
  assert.equal(cover(`jan.ko${LINE}wal@uczelnia.example`), "■");
  assert.equal(cover(`jan@uczelnia.${LINE}example`), "■");
  assert.equal(cover("jan@\n          uczelnia.example"), "■");
  assert.equal(cover(`Indeks 261${LINE}847`), "Indeks ■");
  assert.equal(
    cover(`Kontakt${LINE}jan@uczelnia.example${LINE}Telefon`),
    `Kontakt${LINE}■${LINE}Telefon`,
  );
  assert.equal(cover("jan＠uczelnia.example"), "■");
});

test("long texts do not take long", () => {
  for (const piece of ["a", "a.", "1 ", "@", `a.${LINE}`, " "]) {
    const start = performance.now();
    findSensitive(piece.repeat(20_000 / piece.length));
    assert.ok(performance.now() - start < 300, JSON.stringify(piece));
  }
});

test("texts that do not belong together are not joined", () => {
  assert.deepEqual(findSensitive(`12${BREAK}345${BREAK}67`), []);
  // Except around "@": nothing else looks like this.
  assert.equal(findSensitive(`jan${BREAK}@${BREAK}uczelnia.example`).length, 1);
  assert.deepEqual(findSensitive("ab 12345"), [{ start: 3, end: 8, kind: "digits" }]);
});

test("an email with digits stays an email, so showing numbers does not show it", () => {
  assert.deepEqual(
    findSensitive("266123@student.uczelnia.example").map(({ kind }) => kind),
    ["email"],
  );
});
