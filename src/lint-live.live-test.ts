// Live schema-lint integration tests: spin up real database containers, create
// schemas that hit every rule's flag AND must-not-flag cases, run the real
// introspection (db.ts schema()) + analyzeSchema, and assert the exact warnings.
//
// Why this exists: the unit fixtures are written by the same author as the rules,
// so they share the rules' blind spots (no partial indexes, no enum types → the
// redundant-index / cross-type false positives). These tests ground every rule in
// what the engine actually does:
//   - Postgres: full pipeline (introspect → lint) over a fixture schema.
//   - Postgres/MySQL: the *premises* the dialect tables claim (InnoDB auto-indexes
//     FKs; which words are actually reserved) are executed against the engine.
//
// Requires docker + the postgres:17 / mysql:8 images. Not part of `npm test`;
// run with `npm run test:live`.

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { schema } from "./db.ts";
import { setTrustCheck } from "./trust.ts";

// db.ts refuses to connect until the workspace is trusted; these tests are the trusted user.
setTrustCheck(() => true);
import { analyzeSchema, reservedWordList, type SchemaDiagnostics } from "../webview/schema-lint.ts";

const docker = (args: string[], input?: string): string =>
  execFileSync("docker", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, what: string, timeoutMs = 90_000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try {
      if (fn()) return;
    } catch {
      /* not ready yet */
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await wait(800);
  }
}

// When the test itself runs inside a container, the published 127.0.0.1 port is not
// reachable: set LIVE_DOCKER_NETWORK=<a network this container is on> and the
// database is reached by its address on that network.
const network = process.env.LIVE_DOCKER_NETWORK;

function address(id: string, containerPort: number): { host: string; port: number } {
  if (network) {
    const host = docker([
      "inspect",
      id,
      "--format",
      `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
    ]).trim();
    return { host, port: containerPort };
  }
  const out = docker(["port", id, `${containerPort}/tcp`])
    .trim()
    .split("\n")[0];
  return { host: "127.0.0.1", port: Number(out.split(":").pop()) };
}

/* ------------------------------------------------------------- PostgreSQL */

describe("PostgreSQL (postgres:17 コンテナ・実 introspection → analyzeSchema)", () => {
  let id = "";
  let diags: SchemaDiagnostics;

  const psql = (sql: string) =>
    docker(["exec", "-i", id, "psql", "-q", "-U", "lint", "-d", "lint", "-v", "ON_ERROR_STOP=1", "-f", "-"], sql);

  before(async () => {
    id = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "POSTGRES_USER=lint",
      "-e",
      "POSTGRES_PASSWORD=lint",
      "-e",
      "POSTGRES_DB=lint",
      ...(network ? ["--network", network] : ["-p", "127.0.0.1::5432"]),
      "postgres:17",
    ]).trim();
    // pg_isready answers during the image's init-time temp server too (before the
    // lint database exists / across the restart) — wait for a real query instead.
    await until(() => {
      psql("select 1;");
      return true;
    }, "postgres ready");

    psql(`
      create type member_role as enum ('admin','member');
      create type artist_role as enum ('vocals','guitar','composer');

      -- enum columns: same column name, two *different* named enums (per-context
      -- vocabularies) → must NOT cross-type-mismatch; types must resolve to the
      -- enum name + labels (not USER-DEFINED).
      create table users (id integer primary key, role member_role not null);
      create table song_artists (id integer primary key, role artist_role not null);

      -- FK with no index at all → fk-no-index (Postgres does not auto-index FKs).
      create table posts (id integer primary key, user_id integer not null references users(id));

      -- FK with a full index PLUS a partial unique on the same column:
      -- neither fk-no-index (covered) nor redundant-index (a partial index only
      -- covers its predicate's rows, and is itself a constraint).
      create table score_lists (
        id integer primary key,
        owner_user_id integer not null references users(id),
        list_type text not null
      );
      create index score_lists_owner_idx on score_lists (owner_user_id);
      create unique index one_favorite_per_user on score_lists (owner_user_id) where list_type = 'favorite';

      -- FK whose only index is partial → fk-no-index must still fire.
      create table merge_candidates (
        id integer primary key,
        master_song_id integer not null references users(id),
        status text not null
      );
      create unique index unique_pending on merge_candidates (master_song_id) where status = 'pending';

      -- genuinely redundant full indexes: exact duplicate + prefix of a composite.
      create table dup_idx (id integer primary key, a integer, b integer);
      create index dup_a on dup_idx (a);
      create index dup_ab on dup_idx (a, b);

      -- same column name with genuinely different scalar types → cross-type.
      create table t_cross_a (id integer primary key, ext_ref integer);
      create table t_cross_b (id integer primary key, ext_ref bigint);

      -- money in a float / timestamp without tz / discouraged money type /
      -- reserved word "order" / pg-NON-reserved words typed UNQUOTED (premise:
      -- type, comment, key need no quotes in Postgres → must not be flagged).
      create table t_types (
        id integer primary key,
        price real,
        unit_price numeric,
        created_at timestamp,
        updated_at timestamptz,
        balance money,
        "order" integer,
        type text,
        comment text,
        key integer,
        stripe_customer_id integer
      );

      create table t_nopk (note text);
    `);

    const conn = {
      name: "live",
      kind: "postgres",
      ...address(id, 5432),
      user: "lint",
      password: "lint",
      database: "lint",
      // The throwaway server has no TLS; over LIVE_DOCKER_NETWORK its address is not
      // a loopback one, so say plain text outright instead of relying on the default.
      ssl: false,
    };
    const s = await schema(conn as never);
    diags = analyzeSchema(s as never, "postgres");
  });

  after(() => {
    if (id) docker(["rm", "-f", id]);
  });

  const colCodes = (key: string) => (diags.columns.get(key) ?? []).map((d) => d.code);
  const idxCodes = (key: string) => (diags.indexes.get(key) ?? []).map((d) => d.code);

  test("インデックスの無い FK のとき、fk-no-index が DB 名入りメッセージで出ること", () => {
    const d = (diags.columns.get("posts.user_id") ?? []).find((x) => x.code === "fk-no-index");
    assert.ok(d, "fk-no-index expected on posts.user_id");
    assert.equal(d!.vars.db, "PostgreSQL");
  });

  test("FK が全行インデックスでカバーされているとき、部分 unique が並んでいても fk-no-index を出さないこと", () => {
    assert.ok(!colCodes("score_lists.owner_user_id").includes("fk-no-index"));
  });

  test("FK の唯一のインデックスが部分インデックスのとき、fk-no-index を出すこと", () => {
    assert.ok(colCodes("merge_candidates.master_song_id").includes("fk-no-index"));
  });

  test("全行 FK インデックスの隣に同列の部分 unique があるとき、どちらも redundant-index にしないこと（実在のスキーマで出た誤検知のリグレッション）", () => {
    assert.ok(!idxCodes("score_lists::score_lists_owner_idx").includes("redundant-index"));
    assert.ok(!idxCodes("score_lists::one_favorite_per_user").includes("redundant-index"));
  });

  test("全行インデックスが複合インデックスの prefix のとき、redundant-index を出すこと", () => {
    assert.ok(idxCodes("dup_idx::dup_a").includes("redundant-index"));
    assert.ok(!idxCodes("dup_idx::dup_ab").includes("redundant-index"));
  });

  test("同名カラムが別々の named enum のとき、cross-type-mismatch を出さないこと", () => {
    assert.ok(!colCodes("users.role").includes("cross-type-mismatch"));
    assert.ok(!colCodes("song_artists.role").includes("cross-type-mismatch"));
  });

  test("同名カラムが integer と bigint のとき、cross-type-mismatch を出すこと", () => {
    assert.ok(colCodes("t_cross_a.ext_ref").includes("cross-type-mismatch"));
    assert.ok(colCodes("t_cross_b.ext_ref").includes("cross-type-mismatch"));
  });

  test("金額らしい real カラムは money-float を出し、numeric は出さないこと", () => {
    assert.ok(colCodes("t_types.price").includes("money-float"));
    assert.ok(!colCodes("t_types.unit_price").includes("money-float"));
  });

  test("timestamp は timestamp-no-tz を出し、timestamptz は出さないこと", () => {
    assert.ok(colCodes("t_types.created_at").includes("timestamp-no-tz"));
    assert.ok(!colCodes("t_types.updated_at").includes("timestamp-no-tz"));
  });

  test("money 型は discouraged-type を出すこと", () => {
    assert.ok(colCodes("t_types.balance").includes("discouraged-type"));
  });

  test("order は reserved-word を出し、Postgres で非予約の type / comment / key は出さないこと（クォート無しで作成できた＝前提の実証）", () => {
    assert.ok(colCodes("t_types.order").includes("reserved-word"));
    for (const c of ["type", "comment", "key"]) {
      assert.ok(!colCodes(`t_types.${c}`).includes("reserved-word"), `${c} must not be flagged`);
    }
  });

  test("FK の無い stripe_customer_id は id-no-fk を出すこと", () => {
    assert.ok(colCodes("t_types.stripe_customer_id").includes("id-no-fk"));
  });

  test("主キーの無いテーブルは no-primary-key を出すこと", () => {
    assert.ok((diags.tables.get("t_nopk") ?? []).map((d) => d.code).includes("no-primary-key"));
  });

  test("前提の実証: Postgres は FK の参照側カラムに自動でインデックスを作らないこと", () => {
    const out = docker([
      "exec",
      id,
      "psql",
      "-tA",
      "-U",
      "lint",
      "-d",
      "lint",
      "-c",
      "select count(*) from pg_indexes where tablename='posts' and indexdef like '%user_id%'",
    ]).trim();
    assert.equal(out, "0");
  });

  test("焼き込み済みの postgres 予約語リストが、実エンジン由来（pg_get_keywords R/T＋未クォート列作成失敗）と完全一致すること", () => {
    const words = docker([
      "exec",
      id,
      "psql",
      "-tA",
      "-U",
      "lint",
      "-d",
      "lint",
      "-c",
      "select word from pg_get_keywords() where catcode in ('R','T') order by word",
    ])
      .trim()
      .split("\n")
      .filter(Boolean);
    const failing = words.filter((w, i) => {
      try {
        psql(`create table rw_pg_${i} (${w} int);`);
        return false;
      } catch {
        return true;
      }
    });
    assert.deepEqual(reservedWordList("postgres").sort(), failing.sort());
  });
});

/* ----------------------------------------------------------------- MySQL */

describe("MySQL (mysql:8 コンテナ・方言テーブルの前提の実証)", () => {
  let id = "";

  const sql = (q: string) => docker(["exec", "-i", id, "mysql", "-h127.0.0.1", "-uroot", "-plint", "lint"], q);

  before(async () => {
    id = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "MYSQL_ROOT_PASSWORD=lint",
      "-e",
      "MYSQL_DATABASE=lint",
      "-p",
      "127.0.0.1::3306",
      "mysql:8",
    ]).trim();
    // -h127.0.0.1 hits the final (networked) server, not the init-time temp one.
    await until(
      () => {
        sql("select 1;");
        return true;
      },
      "mysql ready",
      180_000,
    );
  });

  after(() => {
    if (id) docker(["rm", "-f", id]);
  });

  test("前提の実証: InnoDB は FK の参照側カラムに自動でインデックスを作ること（fk-no-index を MySQL で出さない根拠）", () => {
    sql(`
      create table parents (id int primary key);
      create table children (id int primary key, parent_id int not null,
        constraint fk_p foreign key (parent_id) references parents(id));
    `);
    const out = sql(
      "select count(*) from information_schema.statistics where table_schema='lint' and table_name='children' and column_name='parent_id';",
    );
    assert.ok(Number(out.trim().split("\n").pop()) >= 1);
  });

  test("前提の実証: MySQL では key / by は予約語（クォート必須）で、type / comment / user は非予約なこと", () => {
    assert.throws(() => sql("create table t_key (key int);"));
    assert.throws(() => sql("create table t_by (by int);"));
    sql("create table t_ok (type int, comment int, user int);"); // must not throw
  });

  test("焼き込み済みの mysql 予約語リストが、実エンジン由来（KEYWORDS RESERVED=1＋未クォート列作成失敗）と完全一致すること", () => {
    const out = docker(
      ["exec", "-i", id, "mysql", "-h127.0.0.1", "-uroot", "-plint", "-N", "lint"],
      "select lower(word) from information_schema.keywords where reserved = 1 order by word;",
    );
    const words = out.trim().split("\n").filter(Boolean);
    const failing = words.filter((w, i) => {
      try {
        sql(`create table rw_my_${i} (${w} int);`);
        return false;
      } catch {
        return true;
      }
    });
    assert.deepEqual(reservedWordList("mysql").sort(), failing.sort());
  });
});
