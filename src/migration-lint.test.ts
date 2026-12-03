import { test } from "node:test";
import assert from "node:assert/strict";
import { lintMigrationSql, splitMigrationSql } from "./migration-lint.ts";

const codes = (sql: string) => lintMigrationSql(sql).map((w) => w.code);

test("NOT NULL 列を DEFAULT 無しで ADD COLUMN するとき、notnull-no-default を出すこと", () => {
  assert.ok(codes("alter table users add column phone text not null;").includes("notnull-no-default"));
});

test("ADD COLUMN に DEFAULT があるとき、notnull-no-default を出さないこと", () => {
  assert.ok(!codes("alter table users add column phone text not null default '';").includes("notnull-no-default"));
});

test("nullable な ADD COLUMN のとき、notnull-no-default を出さないこと", () => {
  assert.ok(!codes("alter table users add column phone text;").includes("notnull-no-default"));
});

test("numeric(10,2) のように括弧内カンマがあっても not null を検出すること（リグレッション）", () => {
  assert.ok(codes("alter table orders add column amount numeric(10,2) not null;").includes("notnull-no-default"));
});

// Spec: "*_id column without a foreign key" is NOT a per-file warning. Whether the
// final schema has an FK on a column is a schema-level property, covered (with
// cross-migration awareness) by the resulting-schema warnings — analyzeSchema over
// the replayed schema — not by this per-file linter. A column added in one migration
// and given its FK in a later one is a normal pattern, so a per-file check would
// false-positive across the migration history. The id-no-fk here is in schema-lint.

test("_id 列を FK 無しで ADD COLUMN しても、per-file 警告を出さないこと（FK の有無は結果スキーマ警告が判定する）", () => {
  assert.deepEqual(codes("alter table posts add column author_id integer;"), []);
});

test("CREATE TABLE の _id 列に FK が無くても、per-file 警告を出さないこと（結果スキーマ警告が判定する）", () => {
  assert.deepEqual(codes("create table t (id serial primary key, owner_id integer);"), []);
});

test("drizzle 風の複数 CREATE TABLE で FK 無しの _id 列があっても、per-file 警告を出さないこと（後続の別文 ALTER TABLE で FK を貼る前提＝後続で解消される警告を per-file で出さない）", () => {
  const sql =
    'create table "accounts" ("id" text primary key not null, "user_id" text not null, "account_id" text not null);\n' +
    'create table "users" ("id" text primary key not null);';
  assert.deepEqual(codes(sql), []);
});

test("up セクションの DROP TABLE / DROP COLUMN のとき、destructive を出すこと", () => {
  assert.ok(
    codes("-- migrate:up\ndrop table legacy;\n-- migrate:down\ncreate table legacy ();").includes("destructive"),
  );
  assert.ok(codes("alter table users drop column nickname;").includes("destructive"));
});

test("down セクションの DROP は無視すること（up だけを見る）", () => {
  const sql = "-- migrate:up\ncreate table t (id serial primary key);\n-- migrate:down\ndrop table t;";
  assert.ok(!codes(sql).includes("destructive"));
});

test("up があるのに down セクションが無いとき、no-down を出すこと（ロールバック不可）", () => {
  const sql = "-- migrate:up\nalter table users add column nickname text;";
  assert.ok(codes(sql).includes("no-down"));
});

test("down セクションがコメント/空だけのとき、no-down を出すこと", () => {
  const sql = "-- migrate:up\ncreate table t (id serial primary key);\n-- migrate:down\n-- nothing to undo";
  assert.ok(codes(sql).includes("no-down"));
});

test("up と down の両方に文があるとき、no-down を出さないこと", () => {
  const sql = "-- migrate:up\ncreate table t (id serial primary key);\n-- migrate:down\ndrop table t;";
  assert.ok(!codes(sql).includes("no-down"));
});

test("up/down マーカーが無い素の SQL のとき、no-down を出さないこと（前方専用・drizzle を誤検知しない）", () => {
  assert.ok(!codes("create table t (id serial primary key);").includes("no-down"));
});

test("マーカーはあるが up に文が無いとき、no-down を出さないこと", () => {
  const sql = "-- migrate:up\n-- (intentionally empty)\n-- migrate:down\ndrop table t;";
  assert.ok(!codes(sql).includes("no-down"));
});

// Spec: the detail panel splits a migration into up/down bodies for display.

test("dbmate マーカーがあるとき、up と down の本文をマーカー行を除いて取り出すこと", () => {
  const sql = "-- migrate:up\ncreate table t (id int);\n-- migrate:down\ndrop table t;";
  assert.deepEqual(splitMigrationSql(sql), { marked: true, up: "create table t (id int);", down: "drop table t;" });
});

test("マーカーが無い素の SQL のとき、marked:false で全文を up に入れ down は空にすること", () => {
  const sql = "create table t (id int);";
  assert.deepEqual(splitMigrationSql(sql), { marked: false, up: "create table t (id int);", down: "" });
});

test("up マーカーはあるが down が無いとき、marked:true で down を空にすること", () => {
  const sql = "-- migrate:up\nalter table t add column x int;";
  assert.deepEqual(splitMigrationSql(sql), { marked: true, up: "alter table t add column x int;", down: "" });
});

test("セクション本文中のコメントは残し、マーカー行だけ取り除くこと", () => {
  const sql =
    "-- migrate:up\n-- adds x\nalter table t add column x int;\n-- migrate:down\nalter table t drop column x;";
  const r = splitMigrationSql(sql);
  assert.equal(r.up, "-- adds x\nalter table t add column x int;");
  assert.equal(r.down, "alter table t drop column x;");
});

test("同じ問題は重複排除して 1 件にすること", () => {
  const sql = "alter table posts add column author_id integer not null, add column author_id integer not null;";
  const ws = lintMigrationSql(sql).filter((w) => w.code === "notnull-no-default");
  assert.equal(ws.length, 1);
});
