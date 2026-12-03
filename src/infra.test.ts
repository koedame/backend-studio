import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInfraGraph, serviceStatuses, absentServices } from "./infra.ts";
import type { Container } from "./docker";

const container = (name: string, state: string, service = ""): Container => ({
  id: name,
  name,
  image: "",
  ports: "",
  state,
  status: "",
  service,
});

const compose = {
  services: {
    web: { image: "nginx", ports: ["80:80"], depends_on: ["db"] },
    db: { image: "postgres:16" },
  },
  networks: { default: {} },
  volumes: { pgdata: {} },
};

test("compose の services をノード化し、image/ports/depends_on を取り出し、status は unknown であること", () => {
  const g = buildInfraGraph(compose);
  const web = g.services.find((s) => s.name === "web");
  assert.deepEqual(web, {
    name: "web",
    image: "nginx",
    ports: ["80:80"],
    dependsOn: ["db"],
    networks: ["default"],
    volumes: [],
    profiles: [],
    status: "unknown",
  });
});

test("サービスが名前付きボリュームと明示ネットワークを使うとき、それらを取り出すこと（bind mount は除外）", () => {
  const c = {
    services: {
      db: {
        image: "postgres:16",
        networks: ["backend"],
        volumes: ["pgdata:/var/lib/postgresql/data", "./init.sql:/docker-entrypoint-initdb.d/init.sql:ro"],
      },
    },
    networks: { backend: {} },
    volumes: { pgdata: {} },
  };
  const db = buildInfraGraph(c).services[0];
  assert.deepEqual(db.networks, ["backend"]);
  assert.deepEqual(db.volumes, ["pgdata"]);
});

test("network が未宣言のとき、暗黙の default ネットワークに各サービスを載せること", () => {
  const c = { services: { web: { image: "nginx" } } };
  const g = buildInfraGraph(c);
  assert.deepEqual(g.networks, ["default"]);
  assert.deepEqual(g.services[0].networks, ["default"]);
});

test("networks / volumes のキーを取り出すこと（volume はサイズ無しの構造のみ）", () => {
  const g = buildInfraGraph(compose);
  assert.deepEqual(g.networks, ["default"]);
  assert.deepEqual(g.volumes, [{ name: "pgdata" }]);
});

// serviceStatuses: the async runtime overlay (which services are up).

test("compose 名 <project>-<service>-N のコンテナが動いていれば running、コンテナが無ければ absent にすること", () => {
  const s = serviceStatuses(compose, [container("blog-db-1", "running")]);
  assert.equal(s.db, "running");
  assert.equal(s.web, "absent"); // 構成図には出るが docker ps に無い＝未作成
});

test("コンテナは在るが起動していないとき stopped、コンテナ自体が無いとき absent と区別すること（リグレッション: リソース一覧と構成図の数が食い違う原因）", () => {
  const s = serviceStatuses(compose, [container("blog-db-1", "exited"), container("blog-web-1", "running")]);
  assert.equal(s.db, "stopped"); // コンテナは存在（exited）→ リソース一覧にも出る
  assert.equal(s.web, "running");
});

test("コンテナが無いサービスを absentServices が image / profiles 付きで返し、在るものは除くこと", () => {
  const c = {
    services: { web: { image: "nginx" }, cli: { image: "tool", profiles: ["tools"] }, db: { image: "postgres:16" } },
  };
  const rows = absentServices(c, [container("blog-db-1", "running")]); // db は在る
  assert.deepEqual(rows, [
    { name: "web", image: "nginx", profiles: [] },
    { name: "cli", image: "tool", profiles: ["tools"] },
  ]);
});

test("固定 container_name でも compose service ラベルで running を突合すること", () => {
  const s = serviceStatuses(compose, [container("blog-db", "running", "db")]);
  assert.equal(s.db, "running");
});
