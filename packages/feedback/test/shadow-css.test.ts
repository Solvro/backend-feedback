import assert from "node:assert/strict";
import { test } from "node:test";
import { shadowCss } from "../build/shadow-css.ts";

test("styles are made for a shadow root on somebody else's page", () => {
  const css = shadowCss(
    '@layer properties{@supports (x){*,:before{--tw-a:0;--tw-b:initial}}}:root{--spacing:.25rem}.a{margin:-1.5rem}@property --tw-a{syntax:"*";inherits:false}',
  );
  assert.equal(
    css,
    "@layer properties{*,:before{--tw-a:0;--tw-b:initial}}:host{--spacing:4px}.a{margin:-24px}",
  );
});
