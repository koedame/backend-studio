import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isValidTimeZone,
  displayTimeZone,
  tzAbbrev,
  formatDateTime,
  formatTimeOfDay,
  formatTimestamp,
} from "./datetime.ts";

// A fixed UTC instant: 2026-01-02 03:04:05Z (January = winter, so US zones are on
// standard time → "EST", not "EDT").
const D = new Date("2026-01-02T03:04:05Z");

test("isValidTimeZone は IANA 名を受け入れ、不正な値を弾くこと", () => {
  assert.equal(isValidTimeZone("Asia/Tokyo"), true);
  assert.equal(isValidTimeZone("UTC"), true);
  assert.equal(isValidTimeZone("Not/AZone"), false);
  assert.equal(isValidTimeZone(""), false);
});

test("tzAbbrev はロケールに応じた短いゾーン名を返すこと（ja は JST・en は GMT+9）", () => {
  assert.equal(tzAbbrev(D, "ja", "Asia/Tokyo"), "JST");
  assert.equal(tzAbbrev(D, "en", "Asia/Tokyo"), "GMT+9");
  assert.equal(tzAbbrev(D, "en", "UTC"), "UTC");
});

test("formatTimestamp はタイムゾーンを適用しゾーン名を必ず付けること（uiLocale=en）", () => {
  // +9: still Jan 2, 12:04:05.
  assert.equal(formatTimestamp(D, "Asia/Tokyo"), "2026-01-02 12:04:05 GMT+9");
  // -5 in January: rolls back to Jan 1, 22:04:05.
  assert.equal(formatTimestamp(D, "America/New_York"), "2026-01-01 22:04:05 EST");
  assert.equal(formatTimestamp(D, "UTC"), "2026-01-02 03:04:05 UTC");
});

test("formatTimeOfDay は時刻＋ゾーン名を24時間表記で返すこと", () => {
  assert.equal(formatTimeOfDay(D, "en", "Asia/Tokyo"), "12:04:05 GMT+9");
  assert.equal(formatTimeOfDay(D, "en", "UTC"), "03:04:05 UTC");
});

test("formatDateTime はタイムゾーンごとに異なる時刻とゾーン名を含むこと", () => {
  assert.match(formatDateTime(D, "en", "Asia/Tokyo"), /12:04.*GMT\+9/);
  assert.match(formatDateTime(D, "en", "UTC"), /3:04.*UTC/);
});

test("displayTimeZone は設定値を解決し、auto/不正はシステム既定(undefined)にすること", () => {
  const saved = (globalThis as { window?: unknown }).window;
  const set = (timezone: string) => {
    (globalThis as { window?: unknown }).window = { __BACKEND_STUDIO_SETTINGS__: { timezone } };
  };
  try {
    set("Asia/Tokyo");
    assert.equal(displayTimeZone(), "Asia/Tokyo");
    set("auto");
    assert.equal(displayTimeZone(), undefined);
    set("Not/AZone");
    assert.equal(displayTimeZone(), undefined);
    set("");
    assert.equal(displayTimeZone(), undefined);
  } finally {
    if (saved === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = saved;
  }
});
