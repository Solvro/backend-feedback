import assert from "node:assert/strict";
import { test } from "node:test";
import { describeFace, isSameFace } from "../src/picture/fonts.ts";
import { nextScale } from "../src/picture/prepare.ts";

test("the same face is recognised however it is written", () => {
  const face = describeFace('"Open Sans"', "", "", "U+0-7F, U+4??");
  assert.ok(isSameFace(face, describeFace("open sans", "400", "normal", "u+0000-007f,U+400-4FF")));
  assert.ok(
    isSameFace(describeFace("A", "bold", "", ""), describeFace("a", "700", "", "U+0-10FFFF")),
  );
  for (const other of [
    describeFace("Open", "400", "normal", "U+0-7F, U+4??"),
    describeFace("Open Sans", "700", "normal", "U+0-7F, U+4??"),
    describeFace("Open Sans", "400", "italic", "U+0-7F, U+4??"),
    describeFace("Open Sans", "400", "normal", "U+0-7F"),
    describeFace("Open Sans", "400", "normal", "U+0-7F, U+5??"),
  ])
    assert.ok(!isSameFace(face, other), JSON.stringify(other));
});

test("a file over the limit gets as small as needed, and not much smaller", () => {
  const allowed = 5_000_000;
  for (const bytes of [5_000_001, 8_000_000, 20_000_000, 400_000_000]) {
    const scale = nextScale(1, bytes, allowed);
    const expected = bytes * scale ** 2;
    assert.ok(expected < allowed && expected > allowed * 0.85, `${bytes}: ${expected}`);
  }
});
