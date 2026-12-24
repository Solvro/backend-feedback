import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanAddress, cleanTitle } from "../src/page.ts";

const ada = { id: "77812", name: "Ada Kowalska", email: "ada.kowalska@uczelnia.example" };
const at = (path: string, person: Parameters<typeof cleanAddress>[1] = ada) =>
  cleanAddress(`https://app.example${path}`, person).replace("https://app.example", "");

test("an address does not say who the person is", () => {
  const paths: [string, string][] = [
    ["/users/77812/Ada-Kowalska", "/users/*/*"],
    ["/users/77812/ada-kowalska/quizzes", "/users/*/*/quizzes"],
    ["/u/adakowalska", "/u/*"],
    ["/u/kowalska.ada", "/u/*"],
    ["/u/ada.kowalska%40uczelnia.example", "/u/*"],
    ["/u/kto%C5%9B@example.com", "/u/*"],
    ["/student/266123", "/student/*"],
    ["/student/s266123/oceny", "/student/*/oceny"],
    ["/quiz/7", "/quiz/*"],
    ["/quiz/3f2a5c1e-8d7b-4a6f-9c0d-1e2f3a4b5c6d", "/quiz/*"],
    ["/share/a8Kx92mZq1LpT7vB", "/share/*"],
    ["/reset/clx3k2j9d0001", "/reset/*"],
    ["/quiz?user=Ada#kowalska", "/quiz"],
    ["/quiz;jsessionid=8F3A/wyniki", "/quiz/wyniki"],
  ];
  for (const [path, clean] of paths) assert.equal(at(path), clean, path);
});

test("a name is found without its Polish letters, and the other way round", () => {
  const person = { name: "Łucja Żółć" };
  for (const path of [
    "/u/lucja",
    "/u/zolc-lucja",
    "/u/%C5%81ucja",
    "/u/Z%CC%87o%CC%81%C5%82c%CC%81",
  ])
    assert.equal(at(path, person), "/u/*", path);
});

test("names of pages stay readable", () => {
  for (const path of [
    "/",
    "/quiz/wyniki",
    "/quizzes/analiza-matematyczna-1/edit",
    "/pl/oferta-2026",
    "/v2/dashboard",
    "/admin/",
  ])
    assert.equal(at(path), path);
});

test("without a person ids, emails and long numbers go too", () => {
  for (const person of [null, undefined])
    assert.equal(at("/users/77812/ada@uczelnia.example", person), "/users/*/*");
});

test("a title does not say who the person is", () => {
  const titles: [string, string][] = [
    ["Ada Kowalska (ada@uczelnia.example)", "* (*)"],
    ["Profil: Ada Kowalska | Testownik", "Profil: * | Testownik"],
    ["Quizy Kowalskiej", "Quizy *"],
    ["Student 266123", "Student *"],
    ["Quiz: Analiza matematyczna", "Quiz: Analiza matematyczna"],
    ["(3) Wiadomości", "(3) Wiadomości"],
  ];
  for (const [title, clean] of titles)
    assert.equal(cleanTitle(title, ada).replace(/\*( \*)+/g, "*"), clean, title);
});
