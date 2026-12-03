import test from "node:test";
import assert from "node:assert/strict";
import { buildCatalogs, flattenKeys, isLocaleName } from "./i18n-catalog.ts";

test("ネストしたオブジェクトをドット記法のリーフキーにフラット化すること（配列・null はリーフ）", () => {
  const keys = flattenKeys({
    save: "Save",
    menu: { file: { open: "Open" }, edit: "Edit" },
    items: ["a", "b"],
    none: null,
    count: 3,
  });
  assert.deepEqual(keys.sort(), ["count", "items", "menu.edit", "menu.file.open", "none", "save"]);
});

test("ロケール名は 2 文字ベース＋地域/スクリプトを受け、名前空間ファイル名は弾くこと", () => {
  for (const ok of ["en", "ja", "en-US", "pt_BR", "zh-Hans"]) assert.equal(isLocaleName(ok), true, ok);
  for (const ng of ["app", "common", "index", "translation", "EN", "e"]) assert.equal(isLocaleName(ng), false, ng);
});

test("flat レイアウトのとき、和集合に対する各ロケールの欠落キーを対称に出すこと", () => {
  const cats = buildCatalogs([
    { path: "src/locales/en.json", content: JSON.stringify({ save: "Save", cancel: "Cancel", only: { en: "x" } }) },
    { path: "src/locales/ja.json", content: JSON.stringify({ save: "保存", extra: "余剰" }) },
  ]);
  assert.equal(cats.length, 1);
  assert.equal(cats[0].dir, "src/locales");
  assert.equal(cats[0].totalKeys, 4); // save, cancel, only.en, extra
  const en = cats[0].locales.find((l) => l.locale === "en")!;
  const ja = cats[0].locales.find((l) => l.locale === "ja")!;
  assert.deepEqual(en.missing, ["extra"]); // ja だけにあるキーは en の欠落
  assert.deepEqual(ja.missing, ["cancel", "only.en"]);
});

test("dir-per-locale レイアウトのとき、名前空間をキーの接頭辞にして突合すること", () => {
  const cats = buildCatalogs([
    { path: "locales/en/common.json", content: JSON.stringify({ save: "Save", cancel: "Cancel" }) },
    { path: "locales/en/auth.json", content: JSON.stringify({ login: "Log in" }) },
    { path: "locales/ja/common.json", content: JSON.stringify({ save: "保存" }) },
    { path: "locales/ja/auth.json", content: JSON.stringify({ login: "ログイン" }) },
  ]);
  assert.equal(cats.length, 1);
  assert.equal(cats[0].dir, "locales");
  const ja = cats[0].locales.find((l) => l.locale === "ja")!;
  assert.deepEqual(ja.missing, ["common.cancel"]);
  assert.deepEqual(ja.files, ["locales/ja/auth.json", "locales/ja/common.json"]);
});

test("ロケールが 1 つしか無いディレクトリは比較対象が無いのでカタログにしないこと", () => {
  const cats = buildCatalogs([
    { path: "config/i18n/en.json", content: "{}" },
    { path: "config/i18n/settings.json", content: "{}" }, // 非ロケール名 → 無視
  ]);
  assert.equal(cats.length, 0);
});

test("JSON として壊れたファイルは error 付きで報告し、和集合からは除外すること", () => {
  const cats = buildCatalogs([
    { path: "locales/en.json", content: JSON.stringify({ save: "Save" }) },
    { path: "locales/ja.json", content: "{ broken" },
    { path: "locales/fr.json", content: JSON.stringify({ save: "Enregistrer" }) },
  ]);
  assert.equal(cats.length, 1);
  const ja = cats[0].locales.find((l) => l.locale === "ja")!;
  assert.ok(ja.error?.includes("locales/ja.json"));
  assert.equal(cats[0].totalKeys, 1); // 壊れた ja は和集合に寄与しない
  assert.deepEqual(ja.missing, []); // 解析不能 → 欠落は主張しない（honest）
});

test("ルートが配列など非オブジェクトの JSON は shape エラーとして報告すること", () => {
  const cats = buildCatalogs([
    { path: "locales/en.json", content: JSON.stringify(["not", "a", "catalog"]) },
    { path: "locales/ja.json", content: "{}" },
  ]);
  const en = cats[0].locales.find((l) => l.locale === "en")!;
  assert.ok(en.error?.includes("not a JSON object"));
});

test("複数のカタログディレクトリがあるとき、それぞれ独立に突合し dir 順に返すこと", () => {
  const cats = buildCatalogs([
    { path: "packages/i18n/locales/en.json", content: JSON.stringify({ a: 1 }) },
    { path: "packages/i18n/locales/ja.json", content: JSON.stringify({ a: 1 }) },
    { path: "apps/admin/locales/en.json", content: JSON.stringify({ b: 1 }) },
    { path: "apps/admin/locales/ja.json", content: JSON.stringify({}) },
  ]);
  assert.deepEqual(
    cats.map((c) => c.dir),
    ["apps/admin/locales", "packages/i18n/locales"],
  );
  assert.deepEqual(cats[0].locales.find((l) => l.locale === "ja")!.missing, ["b"]);
  assert.deepEqual(
    cats[1].locales.flatMap((l) => l.missing),
    [],
  );
});
