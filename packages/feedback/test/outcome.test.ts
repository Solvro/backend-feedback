import assert from "node:assert/strict";
import { test } from "node:test";
import { outcomeOf } from "../src/outcome.ts";

const direct = { preview: { number: 12, publishes: "directly" as const } };
const reviewed = { preview: { number: 12, publishes: "after_review" as const } };
const plain = { known: true, pictures: [], message: "Wynik pokazuje 0% z 1234 punktów." };

test("only a plain text from a preview that publishes directly is called direct", () => {
  assert.equal(outcomeOf({ ...plain, config: direct }), "direct");
  assert.equal(outcomeOf({ ...plain, config: reviewed }), "reviewed");
  assert.equal(outcomeOf({ ...plain, config: { preview: null } }), "reviewed");
  assert.equal(outcomeOf({ ...plain, config: direct, preview: { open: false } }), "reviewed");
  assert.equal(outcomeOf({ ...plain, config: direct, pictures: [{}] }), "picture");
  for (const message of [
    "https://uczelnia.example",
    "www.uczelnia.example",
    "ada@uczelnia.example",
    "nr 266123",
  ])
    assert.equal(outcomeOf({ ...plain, config: direct, message }), "text", message);
});

test("without the service's rules nothing is promised", () => {
  assert.equal(outcomeOf({ ...plain, known: false, config: { preview: null } }), "unknown");
});
