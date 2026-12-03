import { test } from "node:test";
import assert from "node:assert/strict";
import { roleAttributes, type DbRole } from "./db-users.ts";

const role = (o: Partial<DbRole> = {}): DbRole => ({
  name: "r",
  superuser: false,
  canLogin: false,
  createDb: false,
  createRole: false,
  replication: false,
  connLimit: -1,
  validUntil: "",
  memberOf: [],
  ...o,
});

// Spec: which attribute badges (and in what order) a role surfaces.

test("ログイン可能なスーパーユーザーのとき、login と superuser を出すこと", () => {
  assert.deepEqual(roleAttributes(role({ canLogin: true, superuser: true })), [
    { key: "login", tone: "info" },
    { key: "superuser", tone: "danger" },
  ]);
});

test("ログインできないグループロールのとき、先頭を noLogin にすること", () => {
  assert.deepEqual(
    roleAttributes(role()).map((a) => a.key),
    ["noLogin"],
  );
});

test("createdb / createrole / replication を持つとき、login の後に権限バッジを並べること", () => {
  assert.deepEqual(
    roleAttributes(role({ canLogin: true, createDb: true, createRole: true, replication: true })).map((a) => a.key),
    ["login", "createDb", "createRole", "replication"],
  );
});
