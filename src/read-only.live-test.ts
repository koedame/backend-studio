// Live read-only guarantee: README promises Backend Studio never edits data or
// schema. Reading the code shows every statement is a SELECT; this test proves it
// against a real PostgreSQL — all the data-fetching entry points of db.ts run
// once, the SQL Log must hold nothing but SELECT / SHOW / SET, and the session the
// extension opens must make the server itself refuse a write.
//
// Requires docker + the postgres:17 image. Not part of `npm test`; run with
// `npm run test:live`. When the test itself runs inside a container, the published
// 127.0.0.1 port is not reachable: set LIVE_DOCKER_NETWORK=<a network this
// container is on> and the database is reached by its address on that network.

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appliedMigrations,
  dbInfo,
  dbSettings,
  dbUsers,
  drizzleApplied,
  fetchRows,
  listTables,
  prismaApplied,
  schema,
  sqlLog,
  tableRowCounts,
  viewNames,
  withClient,
  type PgConnection,
} from "./db.ts";
import { setTrustCheck } from "./trust.ts";

// db.ts refuses to connect until the workspace is trusted; these tests are the trusted user.
setTrustCheck(() => true);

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

describe("PostgreSQL (postgres:17 コンテナ・実接続)", () => {
  let id = "";
  let conn: PgConnection;

  const psql = (sql: string) =>
    docker(["exec", "-i", id, "psql", "-q", "-U", "ro", "-d", "ro", "-v", "ON_ERROR_STOP=1", "-f", "-"], sql);

  before(async () => {
    const network = process.env.LIVE_DOCKER_NETWORK;
    id = docker([
      "run",
      "-d",
      "--rm",
      "-e",
      "POSTGRES_USER=ro",
      "-e",
      "POSTGRES_PASSWORD=ro",
      "-e",
      "POSTGRES_DB=ro",
      ...(network ? ["--network", network] : ["-p", "127.0.0.1::5432"]),
      "postgres:17",
    ]).trim();
    await until(() => {
      psql("select 1;");
      return true;
    }, "postgres ready");

    psql(`
      create table users (id serial primary key, name text not null, note text);
      create table posts (id serial primary key, user_id int not null references users(id), title text);
      create index posts_user_idx on posts (user_id);
      create view post_titles as select title from posts;
      insert into users (name) values ('a'), ('b');
      insert into posts (user_id, title) values (1, 'x'), (2, 'y');
      analyze;
      create table schema_migrations (version text primary key);
      insert into schema_migrations values ('20260101000000');
      create table _prisma_migrations (migration_name text, finished_at timestamptz, rolled_back_at timestamptz);
      create schema drizzle;
      create table drizzle.__drizzle_migrations (id serial primary key, hash text, created_at bigint);
    `);

    const address = network
      ? {
          host: docker([
            "inspect",
            id,
            "--format",
            `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
          ]).trim(),
          port: 5432,
        }
      : { host: "127.0.0.1", port: Number(docker(["port", id, "5432/tcp"]).trim().split("\n")[0].split(":").pop()) };
    conn = {
      name: "read-only-live-test",
      ...address,
      user: "ro",
      password: "ro",
      database: "ro",
      // The throwaway server has no TLS; over LIVE_DOCKER_NETWORK its address is not
      // a loopback one, so say plain text outright instead of relying on the default.
      ssl: false,
    };
  });

  after(() => {
    if (id) docker(["rm", "-f", id]);
  });

  const rowCount = (table: string) => Number(psql(`copy (select count(*) from ${table}) to stdout;`).trim());

  test("全画面のデータ取得を一通り流したとき、SQL ログに SELECT・SHOW・SET 以外が 1 件も無いこと", async () => {
    await listTables(conn);
    await tableRowCounts(conn);
    await fetchRows(conn, "users");
    await fetchRows(conn, "posts", {
      filters: [{ column: "title", op: "contains", value: "x" }],
      sort: { column: "id", dir: "desc" },
    });
    await dbInfo(conn);
    await dbSettings(conn);
    await dbUsers(conn);
    await viewNames(conn);
    await schema(conn);
    await appliedMigrations(conn, "schema_migrations");
    await prismaApplied(conn, "_prisma_migrations");
    await drizzleApplied(conn);

    const log = sqlLog(conn.name);
    assert.ok(log.length > 10, `SQL ログが空に近い (${log.length} 件)`);
    const offenders = log.filter((e) => !/^\s*(select|show|set)\b/i.test(e.sql)).map((e) => e.sql);
    assert.deepEqual(offenders, []);
    assert.deepEqual(
      log.filter((e) => e.error).map((e) => `${e.sql} → ${e.error}`),
      [],
    );
  });

  test("接続を開いたとき、最初の文が default_transaction_read_only を入れる SET であること", async () => {
    const fresh = { ...conn, name: "read-only-first-statement" };
    await withClient(fresh, async (c) => {
      await c.query("select 1");
    });
    const first = sqlLog(fresh.name).at(-1); // newest first → the last one is the oldest
    assert.match(first?.sql ?? "", /^set default_transaction_read_only = on$/i);
  });

  test("拡張が開いた接続で書き込みを試みたとき、DB が拒否し、データは変わらないこと", async () => {
    const before = [rowCount("users"), rowCount("posts")];
    for (const sql of [
      "insert into users (name) values ('c')",
      "update users set name = 'z'",
      "delete from posts",
      "truncate posts",
      "create table written (id int)",
      "drop table posts cascade",
      "alter table users add column x int",
    ]) {
      await assert.rejects(
        withClient(conn, (c) => c.query(sql)),
        (e: { code?: string }) => e.code === "25006",
        `${sql} が拒否されなかった`,
      );
    }
    assert.deepEqual([rowCount("users"), rowCount("posts")], before);
    assert.equal(psql("copy (select to_regclass('written')) to stdout;").trim(), "\\N");
  });
});
