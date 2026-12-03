import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseMigrationFilename,
  computeMigrationStatus,
  parseDrizzleJournal,
  prismaMigrations,
  reconcile,
  upMigrationFiles,
  isSafeMigrationFileName,
  migrationDirForFile,
  pickMigrationSetup,
} from "./migrations.ts";

// Spec: filenames parse to a version + readable name; status reconciles files
// with the applied versions from the tracking table.

test("dbmate 形式 <version>_<name>.sql のとき、version と name を取り出すこと", () => {
  assert.deepEqual(parseMigrationFilename("0003_create_comments.sql"), { version: "0003", name: "create comments" });
  assert.deepEqual(parseMigrationFilename("20240101120000_add_index.sql"), {
    version: "20240101120000",
    name: "add index",
  });
});

test("Flyway 形式 V<version>__<name>.sql のとき、version と name を取り出すこと", () => {
  assert.deepEqual(parseMigrationFilename("V2__create_posts.sql"), { version: "2", name: "create posts" });
});

test("golang-migrate の .up.sql / .down.sql 接尾辞を除いて version を取ること", () => {
  assert.deepEqual(parseMigrationFilename("000001_init.up.sql"), { version: "000001", name: "init" });
  assert.deepEqual(parseMigrationFilename("000001_init.down.sql"), { version: "000001", name: "init" });
});

test("数値プレフィックスが無いファイルのとき、null を返すこと", () => {
  assert.equal(parseMigrationFilename("README.md"), null);
  assert.equal(parseMigrationFilename("schema.sql"), null);
});

const base = { tool: "dbmate", dir: "db/migrations", table: "schema_migrations" };

test("適用済みバージョンはファイルと突合して applied、未記録のファイルは pending になること", () => {
  const s = computeMigrationStatus({
    ...base,
    files: ["0001_a.sql", "0002_b.sql", "0003_c.sql"],
    applied: ["0001", "0002"],
  });
  assert.deepEqual(
    s.migrations.map((m) => [m.version, m.state]),
    [
      ["0001", "applied"],
      ["0002", "applied"],
      ["0003", "pending"],
    ],
  );
  assert.equal(s.applied, 2);
  assert.equal(s.pending, 1);
});

test("適用済みなのにファイルが無いバージョンのとき、missing として記録すること", () => {
  const s = computeMigrationStatus({ ...base, files: ["0001_a.sql"], applied: ["0001", "0099"] });
  const missing = s.migrations.find((m) => m.version === "0099");
  assert.equal(missing?.state, "missing");
  assert.equal(missing?.file, undefined);
});

test("バージョンは数値順に並ぶこと（リグレッション: 文字列順だと 10 が 2 より前になる）", () => {
  const s = computeMigrationStatus({ ...base, files: ["10_j.sql", "2_b.sql", "1_a.sql"], applied: [] });
  assert.deepEqual(
    s.migrations.map((m) => m.version),
    ["1", "2", "10"],
  );
});

test("up/down のペアは同じ version として 1 件に畳まれること", () => {
  const s = computeMigrationStatus({ ...base, files: ["1_x.up.sql", "1_x.down.sql"], applied: ["1"] });
  assert.equal(s.migrations.length, 1);
  assert.equal(s.migrations[0].state, "applied");
});

// Spec (drizzle): no version column — the journal `when` is the match key, and
// `drizzle.__drizzle_migrations.created_at` stores that same value.

const drizzleJournal = JSON.stringify({
  version: "7",
  dialect: "postgresql",
  entries: [
    { idx: 0, when: 1778919636694, tag: "0000_first_maginty" },
    { idx: 1, when: 1779720199128, tag: "0001_easy_speed_demon" },
    { idx: 2, when: 1779775474175, tag: "0002_perpetual_meteorite" },
  ],
});

test("drizzle の journal を読むとき、tag から version・name・file を、when を match key にすること", () => {
  assert.deepEqual(parseDrizzleJournal(drizzleJournal), [
    { version: "0000", name: "first maginty", file: "0000_first_maginty.sql", matchKey: "1778919636694" },
    { version: "0001", name: "easy speed demon", file: "0001_easy_speed_demon.sql", matchKey: "1779720199128" },
    { version: "0002", name: "perpetual meteorite", file: "0002_perpetual_meteorite.sql", matchKey: "1779775474175" },
  ]);
});

test("壊れた journal JSON のとき、例外でなく空配列を返すこと", () => {
  assert.deepEqual(parseDrizzleJournal("{ not json"), []);
  assert.deepEqual(parseDrizzleJournal(JSON.stringify({})), []);
});

test("drizzle で created_at が journal の when と一致するファイルだけ applied になること", () => {
  const files = parseDrizzleJournal(drizzleJournal);
  // created_at rows from drizzle.__drizzle_migrations (first two applied, last pending).
  const s = reconcile({
    tool: "drizzle",
    dir: "packages/db/drizzle",
    table: "__drizzle_migrations",
    files,
    applied: ["1778919636694", "1779720199128"],
  });
  assert.deepEqual(
    s.migrations.map((m) => [m.version, m.state]),
    [
      ["0000", "applied"],
      ["0001", "applied"],
      ["0002", "pending"],
    ],
  );
  assert.equal(s.applied, 2);
  assert.equal(s.pending, 1);
});

test("drizzle で version プレフィックスが同じ 0000 でも、文字列の created_at では衝突せず突合すること（リグレッション: version で突合すると一致しない）", () => {
  const files = parseDrizzleJournal(drizzleJournal);
  // Matching on version "0000" would never equal a created_at like "1778919636694".
  const s = reconcile({ tool: "drizzle", dir: "d", table: "__drizzle_migrations", files, applied: ["0000", "0001"] });
  assert.equal(s.applied, 0, "version 文字列では created_at と一致しないので applied は 0 件");
});

test("upMigrationFiles は .down.sql（golang-migrate）を除外し、up だけを数値順で返すこと", () => {
  const out = upMigrationFiles(
    ["0002_b.up.sql", "0001_a.down.sql", "0001_a.up.sql", "0010_c.up.sql", "0002_b.down.sql"],
    "golang-migrate",
  );
  assert.deepEqual(out, ["0001_a.up.sql", "0002_b.up.sql", "0010_c.up.sql"]);
});

test("Flyway のとき、U（undo）と R__（repeatable）は replay 対象から除外され V だけ残ること", () => {
  const out = upMigrationFiles(["V1__init.sql", "U1__init.sql", "R__view.sql", "V2__add users.sql"], "flyway");
  assert.deepEqual(out, ["V1__init.sql", "V2__add users.sql"]);
});

test("空白や非 ASCII を含むファイル名は通し、パス区切りを含む名前だけ弾くこと（過剰ガードのリグレッション）", () => {
  assert.equal(isSafeMigrationFileName("V2__add users.sql"), true);
  assert.equal(isSafeMigrationFileName("0001_テーブル追加.sql"), true);
  assert.equal(isSafeMigrationFileName("a/b.sql"), false);
  assert.equal(isSafeMigrationFileName("a\\b.sql"), false);
  assert.equal(isSafeMigrationFileName("nosuffix.txt"), false);
});

test("prisma の <name>/migration.sql は通し、それを使ったディレクトリ脱出は弾くこと", () => {
  assert.equal(isSafeMigrationFileName("20240101120000_init/migration.sql"), true);
  assert.equal(isSafeMigrationFileName("../escape.sql"), false);
  assert.equal(isSafeMigrationFileName("../migration.sql"), false, "親ディレクトリへの脱出を許さない");
  assert.equal(isSafeMigrationFileName("a/b/migration.sql"), false, "2 階層以上は許さない");
  assert.equal(isSafeMigrationFileName("20240101_init/schema.sql"), false, "basename は migration.sql 固定");
});

// Spec (prisma): no version column — each migration is a `<name>/migration.sql`
// subdirectory and `_prisma_migrations.migration_name` (== the dir name) is the
// match key.

test("prisma の migrations ディレクトリ名を列挙するとき、<name>/migration.sql と migration_name を取り出し数値順に並べること", () => {
  assert.deepEqual(prismaMigrations(["20240301_add_posts", "20240101_init", "20240201_add_users"]), [
    { version: "20240101", name: "init", file: "20240101_init/migration.sql", matchKey: "20240101_init" },
    {
      version: "20240201",
      name: "add users",
      file: "20240201_add_users/migration.sql",
      matchKey: "20240201_add_users",
    },
    {
      version: "20240301",
      name: "add posts",
      file: "20240301_add_posts/migration.sql",
      matchKey: "20240301_add_posts",
    },
  ]);
});

test("prisma で migration_name（ディレクトリ名）が追跡テーブルと一致した分だけ applied になること", () => {
  const files = prismaMigrations(["20240101_init", "20240201_add_users", "20240301_add_posts"]);
  // migration_name rows from _prisma_migrations (finished, not rolled back).
  const s = reconcile({
    tool: "prisma",
    dir: "prisma/migrations",
    table: "_prisma_migrations",
    files,
    applied: ["20240101_init", "20240201_add_users"],
  });
  assert.deepEqual(
    s.migrations.map((m) => [m.version, m.state]),
    [
      ["20240101", "applied"],
      ["20240201", "applied"],
      ["20240301", "pending"],
    ],
  );
  assert.equal(s.applied, 2);
  assert.equal(s.pending, 1);
});

test("prisma でパス区切りを含む不正なディレクトリ名は列挙から除外すること", () => {
  assert.deepEqual(
    prismaMigrations(["../evil", "ok_init"]).map((m) => m.matchKey),
    ["ok_init"],
  );
});

// Spec: deep-hierarchy detection — a migration dir nested in a monorepo package
// is resolved from a file found under it, and the shallowest setup is chosen.

test("ルート直下の慣例ディレクトリ内のファイルのとき、その慣例ディレクトリを返すこと", () => {
  assert.equal(migrationDirForFile("db/migrate/0001_init.sql", "db/migrate"), "db/migrate");
  assert.equal(migrationDirForFile("prisma/migrations/0001_x/migration.sql", "prisma/migrations"), "prisma/migrations");
});

test("モノレポで深くネストした慣例ディレクトリのとき、ネストを含むパスを返すこと（階層が深いケース）", () => {
  assert.equal(migrationDirForFile("services/api/db/migrate/0001_init.sql", "db/migrate"), "services/api/db/migrate");
  assert.equal(
    migrationDirForFile("apps/web/prisma/migrations/20240101/migration.sql", "prisma/migrations"),
    "apps/web/prisma/migrations",
  );
});

test("慣例ディレクトリ名が別セグメントの部分文字列のとき、誤マッチせず境界で判定すること", () => {
  // `adb/migratex` must not satisfy the `db/migrate` suffix.
  assert.equal(migrationDirForFile("adb/migratex/0001.sql", "db/migrate"), null);
  assert.equal(migrationDirForFile("src/mymigrations/0001.sql", "migrations"), null);
});

test("慣例ディレクトリ名が複数回現れるとき、最も浅い（左側の）出現を返すこと", () => {
  assert.equal(migrationDirForFile("db/migrate/sub/db/migrate/x.sql", "db/migrate"), "db/migrate");
});

test("候補が複数あるとき、最も浅いディレクトリを選ぶこと（ルート直下がネストより優先）", () => {
  const chosen = pickMigrationSetup([
    { tool: "prisma", dir: "services/a/b/prisma/migrations", table: "_prisma_migrations", order: 0 },
    { tool: "rails", dir: "db/migrate", table: "schema_migrations", order: 2 },
  ]);
  assert.equal(chosen?.tool, "rails");
  assert.equal(chosen?.dir, "db/migrate");
});

test("同じ深さの候補が複数あるとき、プリセット優先順位（order）の小さい方を選ぶこと", () => {
  const chosen = pickMigrationSetup([
    { tool: "dbmate", dir: "db/migrations", table: "schema_migrations", order: 3 },
    { tool: "prisma", dir: "prisma/migrations", table: "_prisma_migrations", order: 0 },
  ]);
  assert.equal(chosen?.tool, "prisma");
});

test("候補が無いとき、null を返すこと", () => {
  assert.equal(pickMigrationSetup([]), null);
});
