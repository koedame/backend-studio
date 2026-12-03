import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDotenv, interpolate, interpolateDeep, layerEnvMaps, collectRefFiles } from "./env.ts";

// Spec: .env parsing and ${VAR} interpolation used to resolve DB credentials.

test("KEY=VALUE 行を解釈し、空行と # コメントを無視すること", () => {
  assert.deepEqual(parseDotenv("# comment\nA=1\n\nB=two\n"), { A: "1", B: "two" });
});

test("値の前後のシングル/ダブルクォートを外すこと", () => {
  assert.deepEqual(parseDotenv(`A="x y"\nB='z'`), { A: "x y", B: "z" });
});

test("= を含む値でも最初の = だけで分割すること（リグレッション: 接続URLが壊れない）", () => {
  assert.deepEqual(parseDotenv("URL=postgres://u:p@h/db?sslmode=require"), {
    URL: "postgres://u:p@h/db?sslmode=require",
  });
});

test("${VAR} を env から置換し、未定義の変数は空文字にすること", () => {
  assert.equal(interpolate("a${X}b${Y}", { X: "1" }), "a1b");
});

test("${VAR:-default} は未設定なら default を使い、設定済みなら env を優先すること", () => {
  assert.equal(interpolate("${POSTGRES_USER:-myapp}", {}), "myapp");
  assert.equal(interpolate("${POSTGRES_USER:-myapp}", { POSTGRES_USER: "real" }), "real");
  assert.equal(interpolate("${Y-def}", {}), "def"); // コロン無しの ${VAR-default} 形式も
});

test("ネストしたオブジェクト/配列の全文字列を再帰的に置換すること", () => {
  assert.deepEqual(interpolateDeep({ p: "${P}", list: ["${P}", 2] }, { P: "secret" }), {
    p: "secret",
    list: ["secret", 2],
  });
});

test("env マップを重ねたとき、後の層が同名キーを上書きすること（.env < .env.staging < process.env）", () => {
  const base = { DB_URL: "postgres://local", SHARED: "base" };
  const staging = { DB_URL: "postgres://staging" };
  const proc = { SHARED: "from-process" };
  assert.deepEqual(layerEnvMaps(base, staging, proc), {
    DB_URL: "postgres://staging", // .env.staging が .env を上書き
    SHARED: "from-process", // process.env が最優先
  });
});

test("envFile が無い接続では base のキーがそのまま残ること（空の上書き層は無害）", () => {
  assert.deepEqual(layerEnvMaps({ A: "1" }, {}, { B: "2" }), { A: "1", B: "2" });
});

// Spec: file-scoped `${file::VAR}` references — pick a specific dotenv file + var.

test("${file::VAR} を指定したとき、その fileMaps のファイルからだけ解決すること", () => {
  const fileMaps = { ".env": { DB_USER: "app" }, ".env.staging": { DB_USER: "stage" } };
  assert.equal(interpolate("${.env::DB_USER}", {}, fileMaps), "app");
  assert.equal(interpolate("${.env.staging::DB_USER}", {}, fileMaps), "stage");
});

test("${file::VAR} はその指定ファイルだけを見て、env(process.env 層) で上書きされないこと", () => {
  // 同名 VAR が env 層にあっても、file-scoped 参照はファイルの値を返す（明示選択の尊重）。
  assert.equal(
    interpolate("${.env::DB_USER}", { DB_USER: "from-env" }, { ".env": { DB_USER: "from-file" } }),
    "from-file",
  );
});

test("${file::VAR} で var がファイルに無いとき、default があれば default・無ければ空文字になること", () => {
  assert.equal(interpolate("${.env::MISSING:-fallback}", {}, { ".env": {} }), "fallback");
  assert.equal(interpolate("${.env::MISSING}", {}, { ".env": {} }), "");
});

test("${file::VAR} で参照ファイルが未ロードのとき、空文字になること（live 判定が false 側に倒れる）", () => {
  assert.equal(interpolate("${.env.prod::DB_URL}", {}, { ".env": { DB_URL: "x" } }), "");
});

test("bare ${VAR} は fileMaps を渡しても従来どおり env 層から解決すること（後方互換）", () => {
  assert.equal(interpolate("${DB_USER}", { DB_USER: "layered" }, { ".env": { DB_USER: "file" } }), "layered");
});

test("${…} の中身が有効な参照でないとき、そのまま残すこと（誤置換しない）", () => {
  assert.equal(interpolate("${1bad}", {}, {}), "${1bad}");
  assert.equal(interpolate("${::}", {}, {}), "${::}");
});

test("collectRefFiles は ${file::VAR} のファイルだけを集め、bare ${VAR} は無視すること", () => {
  const conn = { url: "${.env.prod::DB_URL}", user: "${PLAIN}", note: ["${.env::A}", "${.env::B}"] };
  assert.deepEqual(collectRefFiles(conn).sort(), [".env", ".env.prod"]);
});
