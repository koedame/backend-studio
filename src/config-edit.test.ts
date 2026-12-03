import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { addConnection, addCompose, setMigrations, enableArea, removeTool, removeConnection } from "./config-edit.ts";

// Spec: the Tools screen writes to .backend.yml (creating it when absent), drops
// empty fields, and makes the relevant tool explicit (one tool id per add — env is
// always-on, so it's never bundled in). A tool's config lives in a section named
// after the tool id; removing a tool drops both the id and that section.

test("空の .backend.yml に接続を追加したとき、connections と tools を新規作成すること", () => {
  const out = parse(
    addConnection("", {
      name: "Local",
      kind: "PostgreSQL",
      host: "localhost",
      port: 5432,
      user: "postgres",
      database: "blog",
      password: "${PGPASSWORD}",
    }),
  );
  assert.deepEqual(out.database.connections, [
    {
      name: "Local",
      kind: "PostgreSQL",
      host: "localhost",
      port: 5432,
      user: "postgres",
      database: "blog",
      password: "${PGPASSWORD}",
    },
  ]);
  assert.deepEqual(out.tools, ["database"]);
});

test("URL 方式のとき、空の host/port を書かず url だけ残すこと", () => {
  const out = parse(
    addConnection("", { name: "Staging", kind: "PostgreSQL", url: "postgres://app@db/shop", host: "", database: "" }),
  );
  assert.deepEqual(out.database.connections[0], { name: "Staging", kind: "PostgreSQL", url: "postgres://app@db/shop" });
});

test("envFile 指定の接続を追加したとき、envFile を書き出すこと（staging を .env.staging に紐づけ）", () => {
  const out = parse(
    addConnection("", { name: "Staging", kind: "PostgreSQL", url: "postgres://app@stg/shop", envFile: ".env.staging" }),
  );
  assert.deepEqual(out.database.connections[0], {
    name: "Staging",
    kind: "PostgreSQL",
    url: "postgres://app@stg/shop",
    envFile: ".env.staging",
  });
});

test("envFile が空文字のとき、prune で落とし既定（.env）扱いになること", () => {
  const out = parse(addConnection("", { name: "Local", kind: "PostgreSQL", host: "h", envFile: "" }));
  assert.equal("envFile" in out.database.connections[0], false);
});

test("既存の接続があるとき、置き換えず2件目として追記すること", () => {
  const base = addConnection("", { name: "Local", kind: "PostgreSQL", host: "localhost" });
  const out = parse(addConnection(base, { name: "Staging", kind: "PostgreSQL", host: "stg" }));
  assert.deepEqual(
    out.database.connections.map((c: { name: string }) => c.name),
    ["Local", "Staging"],
  );
});

test("既に database が tools にあるとき、重複させないこと", () => {
  const out = parse(addConnection("tools:\n  - database\n", { name: "Local", kind: "PostgreSQL", host: "h" }));
  assert.deepEqual(out.tools, ["database"]);
});

test("compose を追加したとき、containers.compose と containers tool を設定すること", () => {
  const out = parse(addCompose("", "docker-compose.yml"));
  assert.equal(out.containers.compose, "docker-compose.yml");
  assert.deepEqual(out.tools, ["containers"]);
});

test("migrations を設定したとき、database.migrations を書き database tool を有効化し、空欄は落とすこと", () => {
  const out = parse(setMigrations("", { tool: "dbmate", dir: "db/migrations", table: "schema_migrations" }));
  assert.deepEqual(out.database.migrations, { tool: "dbmate", dir: "db/migrations", table: "schema_migrations" });
  assert.deepEqual(out.tools, ["database"]);
});

test("設定が無いプロジェクトで packages を有効化したとき、packages だけを tools に書くこと（env は always-on）", () => {
  const out = parse(enableArea("", "packages"));
  assert.deepEqual(out.tools, ["packages"]);
});

test("既存 tools がある状態でツールを有効化したとき、既存を保ったまま追記すること", () => {
  const out = parse(enableArea("tools:\n  - database\n", "cicd"));
  assert.deepEqual(out.tools, ["database", "cicd"]);
});

test("既に有効なツールを再度有効化したとき、重複させないこと", () => {
  const out = parse(enableArea("tools:\n  - packages\n", "packages"));
  assert.deepEqual(out.tools, ["packages"]);
});

test("database を削除したとき、tools から外し database セクション(接続込み)も消すこと", () => {
  const base =
    "tools:\n  - database\n  - cicd\ndatabase:\n  connections:\n    - name: Local\n      kind: PostgreSQL\n  migrations:\n    tool: dbmate\n    dir: db/migrations\n";
  const out = parse(removeTool(base, "database"));
  assert.deepEqual(out.tools, ["cicd"]);
  assert.equal(out.database, undefined);
});

test("containers を削除したとき、tools から外し containers セクションも消すこと", () => {
  const base = "tools:\n  - database\n  - containers\ncontainers:\n  compose: docker-compose.yml\n";
  const out = parse(removeTool(base, "containers"));
  assert.deepEqual(out.tools, ["database"]);
  assert.equal(out.containers, undefined);
});

test("packages を削除したとき、設定セクションは無いので tools エントリだけ外すこと", () => {
  const out = parse(removeTool("tools:\n  - packages\n  - cicd\n", "packages"));
  assert.deepEqual(out.tools, ["cicd"]);
});

test("最後のツールを削除したとき、tools を空リストとして残すこと（全表示にフォールバックさせない）", () => {
  const out = parse(removeTool("tools:\n  - packages\ndatabase:\n  connections: []\n", "packages"));
  assert.deepEqual(out.tools, []);
});

test("複数接続のうち名前指定の1つだけを削除し、残りは保持すること", () => {
  const yaml =
    "tools:\n  - database\ndatabase:\n  connections:\n    - name: Local\n      kind: PostgreSQL\n    - name: Staging\n      kind: PostgreSQL\n    - name: Prod\n      kind: PostgreSQL\n";
  const out = parse(removeConnection(yaml, "Staging"));
  assert.deepEqual(
    out.database.connections.map((c: { name: string }) => c.name),
    ["Local", "Prod"],
  );
  assert.deepEqual(out.tools, ["database"]);
});

test("最後の接続を削除したとき、Database ツールごと削除すること（tools からも database セクションからも消える）", () => {
  const yaml =
    "tools:\n  - database\n  - packages\ndatabase:\n  connections:\n    - name: Only\n      kind: PostgreSQL\n";
  const out = parse(removeConnection(yaml, "Only"));
  assert.deepEqual(out.tools, ["packages"]);
  assert.equal(out.database, undefined);
});
