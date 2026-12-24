import assert from "node:assert/strict";
import { test } from "node:test";
import { newCorrectionKey, newReportId } from "../src/report-id.ts";

test("report ids are random UUIDs of version 4", () => {
  const ids = Array.from({ length: 1000 }, newReportId);
  for (const id of ids)
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(new Set(ids).size, 1000);
});

test("correction keys are 32 random bytes in base64url", () => {
  const keys = Array.from({ length: 1000 }, newCorrectionKey);
  for (const key of keys) {
    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(key, "base64url").length, 32);
  }
  assert.equal(new Set(keys).size, 1000);
});
