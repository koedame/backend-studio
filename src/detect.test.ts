import { test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseYaml } from "yaml";
import { detectDbConnections, detectedAreas, normalizeSecret } from "./detect.ts";

const compose = parseYaml(`
services:
  db:
    image: postgres:16
    ports:
      - "5544:5432"
    environment:
      POSTGRES_USER: blog
      POSTGRES_PASSWORD: \${PGPASSWORD:-devpassword}
      POSTGRES_DB: blogdb
  web:
    image: nginx
`);

test("compose の postgres サービスから接続を検出すること（ポートはホスト側、user/db は env から）", () => {
  const conns = detectDbConnections(compose);
  assert.equal(conns.length, 1);
  assert.deepEqual(conns[0], {
    name: "db",
    kind: "PostgreSQL",
    host: "localhost",
    port: 5544,
    user: "blog",
    password: "${PGPASSWORD}",
    database: "blogdb",
  });
});

test("postgres でないサービスは接続として検出しないこと", () => {
  const c = parseYaml("services:\n  web:\n    image: nginx\n  cache:\n    image: redis:7\n");
  assert.deepEqual(detectDbConnections(c), []);
});

test("environment がリスト形式(KEY=VALUE)でも env を読めること", () => {
  const c = parseYaml(
    "services:\n  db:\n    image: postgres\n    ports: ['5432:5432']\n    environment:\n      - POSTGRES_USER=u\n      - POSTGRES_DB=d\n",
  );
  const conn = detectDbConnections(c)[0];
  assert.equal(conn.user, "u");
  assert.equal(conn.database, "d");
});

test("ホストポートが ${VAR:-46432} 形式でも既定値を取り出すこと（リグレッション: :- の : で分割して NaN になっていた）", () => {
  const c = parseYaml(`
services:
  postgres:
    image: postgres:16
    ports:
      - "0.0.0.0:\${POSTGRES_PORT:-46432}:5432"
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-myapp}
`);
  const conn = detectDbConnections(c)[0];
  assert.equal(conn.port, 46432);
  // 非シークレット (user/db) は ${VAR:-default} を温存する（接続時に env.ts が解決）。
  assert.equal(conn.user, "${POSTGRES_USER:-myapp}");
});

test("postgres イメージでもポートも POSTGRES_* env も無いサービス（psql クライアント等）は接続として検出しないこと", () => {
  const c = parseYaml(`
services:
  postgres:
    image: postgres:16
    ports: ["5544:5432"]
    environment:
      POSTGRES_USER: app
  psql:
    image: postgres:16
    entrypoint: ["psql"]
`);
  const conns = detectDbConnections(c);
  assert.equal(conns.length, 1);
  assert.equal(conns[0].name, "postgres");
});

test("${VAR:-default} はシークレットでなく ${VAR} 参照に正規化すること", () => {
  assert.equal(normalizeSecret("${PGPASSWORD:-devpassword}"), "${PGPASSWORD}");
  assert.equal(normalizeSecret("${DB_PASS}"), "${DB_PASS}");
  assert.equal(normalizeSecret("literalpass"), "literalpass");
});

test("検出物に応じて有効エリアを決めること（DB→database, compose→containers, env→env）", () => {
  assert.deepEqual(detectedAreas({ compose: "docker-compose.yml", envFiles: [".env"], database: [{ name: "db" }] }), [
    "database",
    "containers",
    "env",
  ]);
  assert.deepEqual(detectedAreas({ compose: undefined, envFiles: [], database: [] }), []);
  assert.deepEqual(detectedAreas({ compose: "compose.yml", envFiles: [], database: [] }), ["containers"]);
});
