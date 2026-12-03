import { test } from "node:test";
import assert from "node:assert/strict";
import { worstSeverity, imageKey } from "./image-vuln.ts";

test("worstSeverity は最も重い非空バケットを返し、unknown だけなら unknown、クリーンなら null にすること", () => {
  assert.equal(worstSeverity({ critical: 0, high: 1, medium: 9, low: 0, unknown: 0, total: 10 }), "high");
  assert.equal(worstSeverity({ critical: 2, high: 0, medium: 0, low: 0, unknown: 0, total: 2 }), "critical");
  assert.equal(worstSeverity({ critical: 0, high: 0, medium: 0, low: 0, unknown: 4, total: 4 }), "unknown");
  assert.equal(worstSeverity({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0, total: 0 }), null);
});

test("imageKey は digest を落として host と同じ突合キーを返すこと", () => {
  assert.equal(imageKey("postgres:16-alpine"), "postgres:16-alpine");
  assert.equal(imageKey("postgres:16@sha256:abc"), "postgres:16");
});
