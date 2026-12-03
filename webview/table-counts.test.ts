import { test } from "node:test";
import assert from "node:assert/strict";
import { formatRowCount } from "./table-counts.ts";

// Spec: estimated row counts shown in the table list — "~" for estimates,
// abbreviated for large tables, plain "0" for empty, "" for unknown.

test("0 行のとき、~ を付けずに 0 と表示すること", () => {
  assert.equal(formatRowCount(0), "0");
});

test("1000 未満のとき、~ を付けてそのままの数を表示すること", () => {
  assert.equal(formatRowCount(5), "~5");
  assert.equal(formatRowCount(320), "~320");
  assert.equal(formatRowCount(999), "~999");
});

test("千〜百万のとき、k 単位に丸めること", () => {
  assert.equal(formatRowCount(1280), "~1.3k");
  assert.equal(formatRowCount(45000), "~45k");
});

test("百万以上のとき、M 単位に丸めること", () => {
  assert.equal(formatRowCount(1500000), "~1.5M");
  assert.equal(formatRowCount(23400000), "~23.4M");
});

test("十億以上のとき、B 単位に丸めること", () => {
  assert.equal(formatRowCount(2000000000), "~2B");
});

test("負の値（統計未取得）のとき、空文字を返すこと", () => {
  assert.equal(formatRowCount(-1), "");
});
