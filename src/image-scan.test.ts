import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTrivy, parseGrype, parseScan, normSeverity, worstSeverity, pickScanner } from "./image-scan.ts";

test("parseTrivy は全 Results の Vulnerabilities を重大度別に数えること", () => {
  const json = {
    Results: [
      { Target: "os", Vulnerabilities: [{ Severity: "CRITICAL" }, { Severity: "HIGH" }, { Severity: "HIGH" }] },
      { Target: "lib", Vulnerabilities: [{ Severity: "MEDIUM" }, { Severity: "LOW" }] },
      { Target: "empty", Vulnerabilities: null },
    ],
  };
  const c = parseTrivy(json);
  assert.deepEqual(c, { critical: 1, high: 2, medium: 1, low: 1, unknown: 0, total: 5 });
});

test("parseGrype は matches の vulnerability.severity を数え、Negligible を unknown に寄せること", () => {
  const json = {
    matches: [
      { vulnerability: { severity: "Critical" } },
      { vulnerability: { severity: "Negligible" } },
      { vulnerability: { severity: "Low" } },
    ],
  };
  const c = parseGrype(json);
  assert.deepEqual(c, { critical: 1, high: 0, medium: 0, low: 1, unknown: 1, total: 3 });
});

test("parseScan はスキャナ種別で分岐すること", () => {
  assert.equal(parseScan("trivy", { Results: [{ Vulnerabilities: [{ Severity: "HIGH" }] }] }).high, 1);
  assert.equal(parseScan("grype", { matches: [{ vulnerability: { severity: "High" } }] }).high, 1);
});

test("parse 系は壊れた/空入力でも 0 件を返すこと（誤検知しない）", () => {
  for (const bad of [null, {}, [], { Results: "x" }, { matches: 3 }]) {
    assert.equal(parseTrivy(bad).total, 0);
    assert.equal(parseGrype(bad).total, 0);
  }
});

test("normSeverity は既知の重大度のみ受け、それ以外を unknown にすること", () => {
  assert.equal(normSeverity("CRITICAL"), "critical");
  assert.equal(normSeverity("low"), "low");
  assert.equal(normSeverity("negligible"), "unknown");
  assert.equal(normSeverity(""), "unknown");
});

test("worstSeverity は最も重い非空バケットを返し、クリーンなら null にすること", () => {
  assert.equal(worstSeverity({ critical: 0, high: 2, medium: 5, low: 0, unknown: 0, total: 7 }), "high");
  assert.equal(worstSeverity({ critical: 0, high: 0, medium: 0, low: 0, unknown: 3, total: 3 }), "unknown");
  assert.equal(worstSeverity({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0, total: 0 }), null);
});

test("pickScanner は trivy > grype の順で選び、無ければ null にすること", () => {
  assert.equal(pickScanner({ trivy: true, grype: true }), "trivy");
  assert.equal(pickScanner({ grype: true }), "grype");
  assert.equal(pickScanner({}), null);
});
