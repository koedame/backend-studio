// Project files are read even in an untrusted workspace, and the readers run
// synchronously on the extension host, so each one has to finish in time roughly
// proportional to its input — whatever the input looks like. Every case below is a
// long run of an opening token that never closes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { interpolate, interpolateDeep, collectRefFiles } from "./env.ts";
import { detectProvider } from "./providers.ts";
import { detectDbConnections } from "./detect.ts";
import { cfnReferences } from "./iac-cfn.ts";
import { extractHttpMethods, buildRoutes } from "./routes.ts";
import { parseHonoFile } from "./hono.ts";
import { openapiRoutes } from "./openapi.ts";
import { lintMigrationSql } from "./migration-lint.ts";
import { canonType } from "./schema-drift.ts";
import { pnpmLockInfo } from "./packages.ts";

const SIZE = 200_000;
const run = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length));

function withinASecond(fn: () => unknown): void {
  const t0 = performance.now();
  fn();
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
}

test("${ が閉じないまま長く続く値でも、変数の展開と参照ファイルの収集が入力の長さに比例する時間で終わること", () => {
  const value = run("${");
  withinASecond(() => {
    assert.equal(interpolate(value, {}), value);
    interpolateDeep({ host: value, url: value }, {});
    assert.deepEqual(collectRefFiles({ host: value }), []);
  });
});

test("${ が閉じないまま長く続く接続先でも、プロバイダの判定が入力の長さに比例する時間で終わること", () => {
  withinASecond(() => detectProvider(run("${"), run("${")));
});

test("${ が閉じないまま長く続く compose のポートでも、接続の検出が入力の長さに比例する時間で終わること", () => {
  withinASecond(() =>
    detectDbConnections({ services: { db: { image: "postgres", ports: [`${run("${")}:5432`] } } } as never),
  );
});

test("${ が閉じないまま長く続く Fn::Sub でも、参照の抽出が入力の長さに比例する時間で終わること", () => {
  withinASecond(() => cfnReferences({ "Fn::Sub": run("${") }));
});

test("export { が閉じないまま続くルートのファイルでも、メソッドとリソースルートの判定が入力の長さに比例する時間で終わること", () => {
  const content = run("export {");
  withinASecond(() => {
    assert.deepEqual(extractHttpMethods(content), []);
    buildRoutes("remix", "app/routes", [{ path: "app/routes/x.tsx", content }]);
  });
});

test("閉じない括弧が続く Hono のファイルでも、アプリとルートの読み取りが入力の長さに比例する時間で終わること", () => {
  const head = 'import { Hono } from "hono"\nconst app = new Hono()\n';
  for (const unit of ["const a=new Hono(", "const a=new Hono<", "app.on([", "import a, {", "app.get('/:a{"]) {
    withinASecond(() => parseHonoFile(head + run(unit)));
  }
});

test("Hono のコンストラクタの引数に括弧が入れ子になっていても、アプリとして読むこと", () => {
  const model = parseHonoFile(
    'import { Hono } from "hono"\nconst app = new Hono<{ Bindings: Env }>({ getPath: (req) => req.url }).basePath("/api")\n',
  );
  assert.equal(model?.apps.get("app")?.basePath, "/api");
});

test("{ が閉じないまま長く続く OpenAPI のパスでも、ルートの読み取りが入力の長さに比例する時間で終わること", () => {
  withinASecond(() => openapiRoutes({ openapi: "3.0.0", paths: { [`/${run("{")}`]: { get: {} } } }, "openapi.json"));
});

test("( が閉じない add column が続くマイグレーションでも、lint が入力の長さに比例する時間で終わること", () => {
  withinASecond(() => lintMigrationSql(`alter table t ${run("add column a b (")};`));
});

test("( が閉じない・空白が長く続く型名でも、型の正規化が入力の長さに比例する時間で終わること", () => {
  withinASecond(() => {
    canonType(run("("));
    canonType(`a${" ".repeat(SIZE)}b`);
  });
});

test("型名の長さ・精度の括弧を外して正規化すること", () => {
  assert.equal(canonType("VARCHAR (255)"), canonType("varchar"));
  assert.equal(canonType("timestamp(6) with time zone"), canonType("timestamp with time zone"));
});

test("( が閉じないまま長く続く pnpm のロックファイルのキーでも、読み取りが入力の長さに比例する時間で終わること", () => {
  withinASecond(() => pnpmLockInfo(`packages:\n  ? "/a@1.0.0${run("(")}"\n  : {}\n`));
});

test("pnpm のキーの peer の括弧が入れ子になっていても、名前と版を読むこと", () => {
  const info = pnpmLockInfo(
    "lockfileVersion: '9.0'\nsnapshots:\n  a@1.0.0(b@2.0.0(c@3.0.0))(d@4.0.0):\n    dependencies: {}\n",
  );
  assert.equal(info.a?.version, "1.0.0");
});
