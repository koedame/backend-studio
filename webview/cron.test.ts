import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCron, nextRun, nextRuns, describeCron, describeCronInZone } from "./cron.ts";

test("有効な5フィールド式をパースできること", () => {
  const f = parseCron("*/15 0 1 1 *");
  assert.ok(f);
  assert.deepEqual(f.minute, [0, 15, 30, 45]);
  assert.deepEqual(f.hour, [0]);
  assert.deepEqual(f.dom, [1]);
  assert.deepEqual(f.month, [1]);
  assert.equal(f.domRestricted, true);
  assert.equal(f.dowRestricted, false);
});

test("@macro を展開してパースできること", () => {
  assert.deepEqual(parseCron("@daily"), parseCron("0 0 * * *"));
  assert.deepEqual(parseCron("@hourly"), parseCron("0 * * * *"));
  assert.deepEqual(parseCron("@weekly"), parseCron("0 0 * * 0"));
});

test("月・曜日の名前を数値に解決すること", () => {
  assert.deepEqual(parseCron("0 0 1 jan *")?.month, [1]);
  assert.deepEqual(parseCron("0 0 * * mon-fri")?.dow, [1, 2, 3, 4, 5]);
  // 7 と 0 はどちらも日曜 → 0 に畳む
  assert.deepEqual(parseCron("0 0 * * 7")?.dow, [0]);
});

test("計算できない式は null を返すこと（@reboot・フィールド数違い・範囲外）", () => {
  assert.equal(parseCron("@reboot"), null);
  assert.equal(parseCron("* * * *"), null); // 4 fields
  assert.equal(parseCron("* * * * * *"), null); // 6 fields
  assert.equal(parseCron("60 * * * *"), null); // minute out of range
  assert.equal(parseCron("* 24 * * *"), null); // hour out of range
  assert.equal(parseCron(""), null);
  assert.equal(parseCron("foo bar baz qux quux"), null);
});

test("毎日 03:00 の次回実行を UTC で算出すること", () => {
  const from = new Date(Date.UTC(2026, 0, 1, 4, 0)); // Jan 1 04:00Z (past 03:00)
  const n = nextRun("0 3 * * *", from, "utc");
  assert.equal(n?.toISOString(), "2026-01-02T03:00:00.000Z");
});

test("15分ごとの次回3回を算出すること", () => {
  const from = new Date(Date.UTC(2026, 0, 1, 4, 7)); // 04:07Z
  const runs = nextRuns("*/15 * * * *", from, 3, "utc");
  assert.deepEqual(
    runs.map((d) => d.toISOString()),
    ["2026-01-01T04:15:00.000Z", "2026-01-01T04:30:00.000Z", "2026-01-01T04:45:00.000Z"],
  );
});

test("月初4:00 のような疎なスケジュールも短時間で算出すること（フィールド前進）", () => {
  const from = new Date(Date.UTC(2026, 0, 2, 0, 0)); // Jan 2
  const n = nextRun("0 4 1 * *", from, "utc");
  assert.equal(n?.toISOString(), "2026-02-01T04:00:00.000Z");
});

test("曜日指定（毎週月曜 0:00）の次回を算出すること", () => {
  // 2026-01-01 is a Thursday; next Monday is 2026-01-05.
  const from = new Date(Date.UTC(2026, 0, 1, 12, 0));
  const n = nextRun("0 0 * * mon", from, "utc");
  assert.equal(n?.toISOString(), "2026-01-05T00:00:00.000Z");
});

test("dom と dow が両方指定なら OR で一致すること（Vixie cron 準拠）", () => {
  // "0 0 1 * mon" fires on the 1st OR any Monday. From Jan 1 2026 (Thu) the next
  // hit is the first upcoming Monday (Jan 5), not Feb 1.
  const from = new Date(Date.UTC(2026, 0, 1, 12, 0));
  const n = nextRun("0 0 1 * mon", from, "utc");
  assert.equal(n?.toISOString(), "2026-01-05T00:00:00.000Z");
});

test("IANA タイムゾーン（Asia/Tokyo）で次回実行を算出すること", () => {
  // 0 9 * * * in Asia/Tokyo (UTC+9, no DST) → 09:00 JST = 00:00 UTC.
  const from = new Date(Date.UTC(2026, 5, 1, 5, 0)); // Jun 1 05:00Z = 14:00 JST (past 09:00)
  const n = nextRun("0 9 * * *", from, "Asia/Tokyo");
  assert.equal(n?.toISOString(), "2026-06-02T00:00:00.000Z"); // next 09:00 JST
});

test("未知のタイムゾーンは次回実行を捏造せず空配列になること", () => {
  assert.deepEqual(nextRuns("0 9 * * *", new Date(), 1, "Not/AZone"), []);
});

test("計算不能な式は次回実行が空配列になること", () => {
  assert.deepEqual(nextRuns("@reboot", new Date(), 3, "utc"), []);
  assert.deepEqual(nextRuns("nonsense", new Date(), 3, "utc"), []);
});

test("人間可読の記述をキーと変数で返すこと", () => {
  assert.deepEqual(describeCron("* * * * *"), { key: "schedule.desc.everyMinute", vars: {} });
  assert.deepEqual(describeCron("*/15 * * * *"), { key: "schedule.desc.everyNMinutes", vars: { n: "15" } });
  assert.deepEqual(describeCron("30 * * * *"), { key: "schedule.desc.hourlyAt", vars: { m: "30" } });
  assert.deepEqual(describeCron("0 3 * * *"), { key: "schedule.desc.dailyAt", vars: { time: "03:00" } });
  assert.deepEqual(describeCron("0 9 * * 1"), { key: "schedule.desc.weeklyAt", vars: { time: "09:00", dow: "1" } });
  assert.deepEqual(describeCron("0 4 1 * *"), { key: "schedule.desc.monthlyAt", vars: { time: "04:00", day: "1" } });
  assert.deepEqual(describeCron("@daily"), { key: "schedule.desc.dailyAt", vars: { time: "00:00" } });
});

test("一般的なパターンに当てはまらない式は null（生の式を出すのは呼び出し側）", () => {
  assert.equal(describeCron("0 0,12 * * *"), null); // multiple hours
  assert.equal(describeCron("15 9-17 * * 1-5"), null); // business-hours range
  assert.equal(describeCron("@reboot"), null);
});

test("範囲外の式は記述を捏造しない（リグレッション: 0 25 * * * が「25:00」にならない）", () => {
  assert.equal(describeCron("0 25 * * *"), null);
  assert.equal(describeCron("70 * * * *"), null);
});

const FROM = new Date("2026-01-01T00:00:00Z");

test("毎日のスケジュールを表示タイムゾーンに変換すると時刻がずれること（03:00 UTC → 12:00 JST）", () => {
  assert.deepEqual(describeCronInZone("0 3 * * *", FROM, "utc", "Asia/Tokyo"), {
    key: "schedule.desc.dailyAt",
    vars: { time: "12:00" },
  });
});

test("表示タイムゾーンが cron 自身のゾーンと同じなら時刻が変わらないこと（03:00 UTC → 03:00 UTC）", () => {
  assert.deepEqual(describeCronInZone("0 3 * * *", FROM, "utc", "UTC"), {
    key: "schedule.desc.dailyAt",
    vars: { time: "03:00" },
  });
});

test("週次スケジュールは変換で曜日も繰り上がること（月曜 23:00 UTC → 火曜 08:00 JST）", () => {
  assert.deepEqual(describeCronInZone("0 23 * * 1", FROM, "utc", "Asia/Tokyo"), {
    key: "schedule.desc.weeklyAt",
    vars: { time: "08:00", dow: "2" },
  });
});

test("月次スケジュールは変換で日も繰り上がること（1日 23:00 UTC → 2日 08:00 JST）", () => {
  assert.deepEqual(describeCronInZone("0 23 1 * *", FROM, "utc", "Asia/Tokyo"), {
    key: "schedule.desc.monthlyAt",
    vars: { time: "08:00", day: "2" },
  });
});

test("時刻アンカーを持たないスケジュールはどのゾーンでも不変であること（*/15 はそのまま）", () => {
  assert.deepEqual(describeCronInZone("*/15 * * * *", FROM, "utc", "Asia/Tokyo"), {
    key: "schedule.desc.everyNMinutes",
    vars: { n: "15" },
  });
});

test("30分オフセットのゾーンでは毎時スケジュールの分がずれること（:30 UTC → :00 India）", () => {
  assert.deepEqual(describeCronInZone("30 * * * *", FROM, "utc", "Asia/Kolkata"), {
    key: "schedule.desc.hourlyAt",
    vars: { m: "00" },
  });
});

test("未知の表示タイムゾーンのときは変換せず元の記述を返すこと（捏造しない）", () => {
  assert.deepEqual(describeCronInZone("0 3 * * *", FROM, "utc", "Not/AZone"), {
    key: "schedule.desc.dailyAt",
    vars: { time: "03:00" },
  });
});

test("一般パターンに当てはまらない式はゾーン変換しても null であること", () => {
  assert.equal(describeCronInZone("0 0,12 * * *", FROM, "utc", "Asia/Tokyo"), null);
});
