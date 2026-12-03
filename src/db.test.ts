import { test } from "node:test";
import assert from "node:assert/strict";
import { descriptorOf, isLive, dialectFromKind, quoteIdent, soleUniqueColumns } from "./db.ts";

// Spec: the connection `kind` maps to a normalized dialect, so the ERD can apply
// engine-specific advice. Matching is case-insensitive and tolerant of variants.

test("kind が各エンジンを表すとき、正規化された dialect を返すこと", () => {
  assert.equal(dialectFromKind("PostgreSQL"), "postgres");
  assert.equal(dialectFromKind("postgres"), "postgres");
  assert.equal(dialectFromKind("MySQL"), "mysql");
  assert.equal(dialectFromKind("MariaDB"), "mysql");
  assert.equal(dialectFromKind("SQLite"), "sqlite");
  assert.equal(dialectFromKind("SQL Server"), "mssql");
  assert.equal(dialectFromKind("Oracle"), "oracle");
});

test("kind が未知・未指定のとき、unknown を返すこと", () => {
  assert.equal(dialectFromKind("CockroachDB"), "unknown");
  assert.equal(dialectFromKind(undefined), "unknown");
});

// Spec: the connection descriptor shown in the info view exposes host/port/user/
// database but never the password, and parses them from a url when needed.

test("host/port 指定の接続のとき、その値の descriptor を返し password を含めないこと", () => {
  const d = descriptorOf({
    kind: "PostgreSQL",
    host: "db.example.com",
    port: 5432,
    user: "app",
    password: "secret",
    database: "prod",
  });
  assert.deepEqual(d, {
    kind: "PostgreSQL",
    host: "db.example.com",
    port: 5432,
    user: "app",
    database: "prod",
    ssl: true,
    sslMode: "verify-full",
    sslVerification: "full",
    ssh: false,
    sshHostKey: "",
    envFile: "",
  });
  assert.ok(!JSON.stringify(d).includes("secret"));
});

test("ssl: true のとき、証明書とホスト名を検証していると descriptor が示すこと", () => {
  const d = descriptorOf({ host: "db", ssl: true });
  assert.deepEqual([d.ssl, d.sslMode, d.sslVerification], [true, "verify-full", "full"]);
});

test("ssl: require のとき、TLS は有効だが検証していないと descriptor が示すこと", () => {
  const d = descriptorOf({ host: "db", ssl: "require" });
  assert.deepEqual([d.ssl, d.sslMode, d.sslVerification], [true, "require", "none"]);
});

test("url に sslmode があるとき、ssl キーでなく url の sslmode を descriptor が示すこと", () => {
  const d = descriptorOf({
    url: "postgres://u@h/db?sslmode=verify-ca&uselibpqcompat=true&sslrootcert=/ca.pem",
    ssl: "require",
  });
  assert.deepEqual([d.sslMode, d.sslVerification], ["verify-ca", "chain"]);
});

test("url に ssl=0 があるとき、ssl キーや遠隔ホストの既定より url を優先して TLS 無しと descriptor が示すこと", () => {
  const d = descriptorOf({ url: "postgres://u@db.example.com/db?ssl=0", ssl: true });
  assert.deepEqual([d.ssl, d.sslMode], [false, "disable"]);
  assert.equal(descriptorOf({ url: "postgres://u@db.example.com/db?ssl=0" }).ssl, false);
});

test("url に ssl=no-verify があるとき、ssl: true でも検証していないと descriptor が示すこと", () => {
  const d = descriptorOf({ url: "postgres://u@db.example.com/db?ssl=no-verify", ssl: true });
  assert.deepEqual([d.ssl, d.sslVerification], [true, "none"]);
});

test("url 接続のとき、pg と同じく url の host= を接続先として示し、別に書いた host・port は使わないこと", () => {
  const d = descriptorOf({ url: "postgres://u@localhost/db?host=db.example.com", host: "other", port: 1234 });
  assert.equal(d.host, "db.example.com");
  assert.equal(d.port, 5432);
});

test("SSH が pin 付きのとき、ホスト鍵を固定フィンガープリントで確かめると descriptor が示し、無ければ known_hosts と示すこと", () => {
  assert.equal(descriptorOf({ ssh: { host: "b", user: "u", hostKey: "SHA256:x" } }).sshHostKey, "pinned");
  assert.equal(descriptorOf({ ssh: { host: "b", user: "u" } }).sshHostKey, "known_hosts");
});

test("接続が envFile を持つとき、descriptor にそのファイル名を載せ、無ければ空文字にすること", () => {
  assert.equal(descriptorOf({ host: "stg", envFile: ".env.staging" }).envFile, ".env.staging");
  assert.equal(descriptorOf({ host: "localhost" }).envFile, "");
});

test("url 接続のとき、host/port/user/database を url から取り出すこと（password は無視）", () => {
  const d = descriptorOf({ url: "postgres://app:secret@staging.example.com:6543/shop" });
  assert.equal(d.host, "staging.example.com");
  assert.equal(d.port, 6543);
  assert.equal(d.user, "app");
  assert.equal(d.database, "shop");
  assert.ok(!JSON.stringify(d).includes("secret"));
});

test("ssh 設定があるとき、descriptor.ssh が true で、host 未指定なら踏み台の host を表示すること", () => {
  const d = descriptorOf({ user: "app", database: "prod", ssh: { host: "bastion.example.com", user: "deploy" } });
  assert.equal(d.ssh, true);
  assert.equal(d.host, "bastion.example.com");
});

test("ssh だけの接続でも isLive が true になること（踏み台越しに到達可能）", () => {
  assert.equal(isLive({ user: "app", ssh: { host: "bastion", user: "deploy" } }), true);
});

// Spec: identifiers interpolated into SQL are double-quoted with any embedded
// double-quote doubled (the catalog-existence check is the primary defense; this
// is the backstop so a quote in a name can't break out of the quoting).

test("通常のテーブル名のとき、ダブルクォートで囲むこと", () => {
  assert.equal(quoteIdent("users"), '"users"');
});

test("名前にダブルクォートを含むとき、二重化して囲み注入を防ぐこと（リグレッション: 識別子注入）", () => {
  assert.equal(quoteIdent('a"b'), '"a""b"');
  assert.equal(quoteIdent('"; drop table users; --'), '"""; drop table users; --"');
});

// Spec: a column counts as "unique" (→ 1:1 relationship) only when it is the sole
// column of a PRIMARY KEY or UNIQUE constraint. A column that is merely part of a
// composite key is not unique by itself.

test("単一列の PRIMARY KEY / UNIQUE のとき、その列を一意集合に含めること", () => {
  const sole = soleUniqueColumns([
    { kind: "PRIMARY KEY", table_name: "users", column_name: "id", constraint_name: "users_pkey" },
    { kind: "UNIQUE", table_name: "users", column_name: "email", constraint_name: "users_email_key" },
  ]);
  assert.deepEqual([...sole].sort(), ["users.email", "users.id"]);
});

test("複合 UNIQUE の各列のとき、単独では一意でないので含めないこと（リグレッション: 複合キーを 1:1 と誤判定しない）", () => {
  const sole = soleUniqueColumns([
    { kind: "UNIQUE", table_name: "memberships", column_name: "org_id", constraint_name: "memberships_org_user_key" },
    { kind: "UNIQUE", table_name: "memberships", column_name: "user_id", constraint_name: "memberships_org_user_key" },
  ]);
  assert.equal(sole.size, 0);
});

test("複合 PRIMARY KEY の列のとき、単独では一意でないので含めないこと", () => {
  const sole = soleUniqueColumns([
    { kind: "PRIMARY KEY", table_name: "order_items", column_name: "order_id", constraint_name: "order_items_pkey" },
    { kind: "PRIMARY KEY", table_name: "order_items", column_name: "product_id", constraint_name: "order_items_pkey" },
  ]);
  assert.equal(sole.size, 0);
});

test("FOREIGN KEY 行のとき、一意集合に影響しないこと", () => {
  const sole = soleUniqueColumns([
    { kind: "FOREIGN KEY", table_name: "posts", column_name: "user_id", constraint_name: "posts_user_fk" },
  ]);
  assert.equal(sole.size, 0);
});
