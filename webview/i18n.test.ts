import { test } from "node:test";
import assert from "node:assert/strict";
import { translate, cronHuman } from "./i18n.ts";

// Spec: translate resolves a key for a locale, falling back to English, then to
// the key itself, and fills {placeholder} vars.

test("キーがロケール辞書にあるとき、その言語の訳を返すこと", () => {
  assert.equal(translate("ja", "state.error"), "エラーが発生しました");
  assert.equal(translate("en", "state.error"), "Something went wrong");
});

test("地域コード付きロケール(ja-JP)のとき、基底言語(ja)の辞書を使うこと", () => {
  assert.equal(translate("ja-JP", "state.error"), "エラーが発生しました");
});

test("未対応ロケールのとき、英語にフォールバックすること", () => {
  assert.equal(translate("zz", "state.error"), "Something went wrong");
});

test("キーが辞書に無いとき、キー文字列をそのまま返すこと（リグレッション: 欠落キーを可視化する）", () => {
  assert.equal(translate("en", "missing.key"), "missing.key");
});

test("{n} プレースホルダを vars の値で置換すること", () => {
  assert.equal(translate("en", "schedule.count", { n: 42 }), "42 jobs");
  assert.equal(translate("ja", "schedule.count", { n: 42 }), "42 件");
});

// cronHuman: phrase localized via the module locale (en in tests). With a zone
// context carrying a label, clock-time shapes get the zone appended so the
// recurring time states its zone too (ユーザー要求: スケジュール句にもTZ).
const FROM = new Date("2026-01-01T00:00:00Z");
const TZ = { from: FROM, cronZone: "utc" as const, displayZone: "Asia/Tokyo", label: "JST" };

test("時刻を持つ周期句にゾーンラベルを付けること（0 0 UTC → Daily at 09:00 JST）", () => {
  assert.equal(cronHuman("0 0 * * *", TZ), "Daily at 09:00 JST");
});

test("時刻アンカーのない句にはゾーンラベルを付けないこと（*/15 はそのまま）", () => {
  assert.equal(cronHuman("*/15 * * * *", TZ), "Every 15 minutes");
});

test("一般パターンに当てはまらない式は生の式を返しゾーンラベルも付けないこと", () => {
  assert.equal(cronHuman("0 0,12 * * *", TZ), "0 0,12 * * *");
});

test("ゾーン文脈を渡さないとき（Platform 等）は変換もラベルもしないこと", () => {
  assert.equal(cronHuman("0 0 * * *"), "Daily at 00:00");
});
