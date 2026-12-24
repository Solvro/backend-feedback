import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { listRoutes } from "../src/cli.ts";
import { routeTemplate } from "../src/route.ts";

test("every parameter value is replaced by its name", () => {
  const cases: [string, Parameters<typeof routeTemplate>[1], string | undefined][] = [
    ["/", {}, "/"],
    ["/quizzes", {}, "/quizzes"],
    ["/quiz/3f2a", { quizId: "3f2a" }, "/quiz/[quizId]"],
    ["/pl/quiz/3f2a/edit", { locale: "pl", quizId: "3f2a" }, "/[locale]/quiz/[quizId]/edit"],
    ["/docs/a/b", { slug: ["a", "b"] }, "/docs/[...slug]"],
    ["/docs", { slug: undefined }, "/docs"],
    ["/files/a/b", { "*": "a/b" }, "/files/[...rest]"],
    ["/quiz/%C5%BC%C3%B3%C5%82w", { name: "żółw" }, "/quiz/[name]"],
    ["/quiz/żółw", { name: "%C5%BC%C3%B3%C5%82w" }, "/quiz/[name]"],
    ["/quiz/3f2a/?code=x#y", { quizId: "3f2a" }, "/quiz/[quizId]"],
  ];
  for (const [path, params, expected] of cases)
    assert.equal(routeTemplate(path, params), expected, path);
});

test("when unsure it replaces more, or gives nothing", () => {
  // A fixed part that happens to equal a value.
  assert.equal(routeTemplate("/quiz/quiz", { quizId: "quiz" }), "/[quizId]/[quizId]");
  // A value that is not in the path: the path was rewritten.
  assert.equal(routeTemplate("/quiz/abc", { quizId: "xyz" }), undefined);
  // Parts that look like identifiers and were not given as parameters.
  assert.equal(routeTemplate("/quiz/123", {}), undefined);
  assert.equal(routeTemplate("/quiz/3f2a1c9e-1b2c-4d5e-8f90-266123789abc", {}), undefined);
  assert.equal(routeTemplate("/quiz/analiza-matematyczna-2", {}), undefined);
  // Characters that a template may not have.
  assert.equal(routeTemplate("/quiz/żółw", {}), undefined);
  assert.equal(routeTemplate("/a b", {}), undefined);
  assert.equal(routeTemplate("/x/v", { "a b": "v" }), undefined);
  assert.equal(routeTemplate(null, {}), undefined);
  assert.equal(routeTemplate("quiz", {}), undefined);
  assert.equal(routeTemplate(`/${"a".repeat(250)}`, {}), undefined);
});

test("the command lists the templates of a Next.js application", () => {
  const project = mkdtempSync(join(tmpdir(), "routes-"));
  try {
    for (const file of [
      "src/app/page.tsx",
      "src/app/layout.tsx",
      "src/app/(main)/quizzes/page.tsx",
      "src/app/(main)/quiz/[quizId]/page.tsx",
      "src/app/(main)/quiz/[quizId]/loading.tsx",
      "src/app/@modal/(.)quiz/[quizId]/page.tsx",
      "src/app/docs/[[...slug]]/page.mdx",
      "src/app/_private/page.tsx",
      "src/app/api/health/route.ts",
      "pages/_app.tsx",
      "pages/api/x.ts",
      "pages/old/index.tsx",
      "pages/old/[id].tsx",
    ]) {
      mkdirSync(dirname(join(project, file)), { recursive: true });
      writeFileSync(join(project, file), "");
    }
    assert.deepEqual(listRoutes(project), [
      "/",
      "/docs",
      "/docs/[...slug]",
      "/old",
      "/old/[id]",
      "/quiz/[quizId]",
      "/quizzes",
    ]);
  } finally {
    rmSync(project, { recursive: true });
  }
});
