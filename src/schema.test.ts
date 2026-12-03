import { test } from "node:test";
import assert from "node:assert/strict";
import { ormFromMigrationTool, normalizeOrms, soleUniqueColumns } from "./schema.ts";

test("ORM 同梱のマイグレーションツールのとき、対応する ORM を返すこと", () => {
  assert.equal(ormFromMigrationTool("rails"), "activerecord");
  assert.equal(ormFromMigrationTool("ridgepole"), "activerecord");
  assert.equal(ormFromMigrationTool("alembic"), "sqlalchemy");
  assert.equal(ormFromMigrationTool("prisma"), "prisma");
  assert.equal(ormFromMigrationTool("drizzle"), "drizzle");
});

test("ツール非依存の素 SQL マイグレータ（dbmate 等）のとき、ORM を推定しないこと（null）", () => {
  assert.equal(ormFromMigrationTool("dbmate"), null);
  assert.equal(ormFromMigrationTool("flyway"), null);
  assert.equal(ormFromMigrationTool("golang-migrate"), null);
  assert.equal(ormFromMigrationTool(undefined), null);
});

test("明示 database.orm が string / string[] のとき、既知 id へ正規化・重複排除すること", () => {
  assert.deepEqual(normalizeOrms("ActiveRecord"), ["activerecord"]);
  assert.deepEqual(normalizeOrms(["drizzle", "drizzle", "prisma"]), ["drizzle", "prisma"]);
});

test("未知の orm id や非文字列のとき、落とすこと（誤検知ゼロ寄り）", () => {
  assert.deepEqual(normalizeOrms(["activerecord", "frobnicate", 42, null]), ["activerecord"]);
  assert.deepEqual(normalizeOrms(undefined), []);
  assert.deepEqual(normalizeOrms({}), []);
});

test("soleUniqueColumns は schema.ts に移設後も同じ振る舞いをすること（単一 PK は含む・複合は含まない）", () => {
  const sole = soleUniqueColumns([
    { kind: "PRIMARY KEY", table_name: "users", column_name: "id", constraint_name: "users_pkey" },
    { kind: "UNIQUE", table_name: "t", column_name: "a", constraint_name: "t_ab" },
    { kind: "UNIQUE", table_name: "t", column_name: "b", constraint_name: "t_ab" },
  ]);
  assert.ok(sole.has("users.id"));
  assert.ok(!sole.has("t.a"));
});
