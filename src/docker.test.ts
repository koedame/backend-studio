import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTrustCheck } from "./trust.ts";
import {
  containerAction,
  containerLogs,
  resolveProjectContainer,
  parsePs,
  parseStats,
  psArgs,
  volumeSizeMap,
  parseLogs,
  isLocalDockerHost,
  parseContextInspect,
} from "./docker.ts";

// Spec: parsing of `docker ps`/`docker stats` JSON-line output, and project scoping.

test("プロジェクト未指定のとき、ラベルフィルタを付けないこと", () => {
  assert.ok(!psArgs().includes("--filter"));
});

test("プロジェクト指定のとき、compose project ラベルで絞り込むこと（ホスト全体を出さない）", () => {
  const args = psArgs("blog");
  assert.ok(args.includes("--filter"));
  assert.ok(args.includes("label=com.docker.compose.project=blog"));
});

test("不正なプロジェクト名を拒否すること（リグレッション: フィルタ経由のコマンド注入を防ぐ）", () => {
  assert.throws(() => psArgs("blog; rm -rf /"));
});

test("docker ps の JSON 行から必要なフィールドを取り出すこと", () => {
  const out = parsePs(
    '{"ID":"abc","Names":"web","Image":"nginx","Ports":"80/tcp","State":"running","Status":"Up 3 minutes"}\n',
  );
  assert.deepEqual(out, [
    { id: "abc", name: "web", image: "nginx", ports: "80/tcp", state: "running", status: "Up 3 minutes", service: "" },
  ]);
});

test("Labels から compose service を取り出すこと（固定 container_name でも突合できる）", () => {
  const out = parsePs(
    '{"ID":"x","Names":"blog-db","Image":"postgres:16","State":"running","Status":"Up 1 minute","Labels":"com.docker.compose.project=blog,com.docker.compose.service=db"}',
  );
  assert.equal(out[0].service, "db");
});

test("空行を無視すること（リグレッション: 末尾改行でクラッシュしない）", () => {
  assert.equal(parsePs("\n\n").length, 0);
});

test("docker stats を name キーで CPU/メモリにまとめること", () => {
  assert.deepEqual(parseStats('{"Name":"web","CPUPerc":"2.30%","MemUsage":"128MiB / 1.9GiB"}'), {
    web: { cpu: "2.30%", memory: "128MiB / 1.9GiB" },
  });
});

// Spec: `docker system df -v` volume rows → compose-volume-name → size, scoped to
// one project, keyed by the com.docker.compose.volume label.
const volRow = (name: string, size: string, project: string, composeVol: string) => ({
  Name: name,
  Size: size,
  Labels: `com.docker.compose.project=${project},com.docker.compose.volume=${composeVol}`,
});

test("プロジェクトが一致する volume だけを compose volume 名をキーに size へ変換すること", () => {
  const rows = [volRow("blog_pgdata", "128MB", "blog", "pgdata"), volRow("other_data", "9MB", "other", "data")];
  assert.deepEqual(volumeSizeMap(rows, "blog"), { pgdata: "128MB" });
});

test("Size が N/A の volume は除外すること", () => {
  assert.deepEqual(volumeSizeMap([volRow("blog_pgdata", "N/A", "blog", "pgdata")], "blog"), {});
});

test("compose ラベルが無い volume は Name をキーにフォールバックすること", () => {
  assert.deepEqual(volumeSizeMap([{ Name: "lonely", Size: "3MB", Labels: "" }]), { lonely: "3MB" });
});

// Spec: `docker logs --timestamps` stdout/stderr (captured separately by execFile)
// merged back into timestamp order, each line tagged with its stream.
test("stdout と stderr をタイムスタンプ順にマージし、各行に stream を付けること", () => {
  const out = "2026-06-04T12:00:01.100Z ready\n2026-06-04T12:00:01.500Z accepting";
  const err = "2026-06-04T12:00:01.300Z could not open file";
  assert.deepEqual(
    parseLogs(out, err).map((l) => [l.text, l.stream]),
    [
      ["ready", "out"],
      ["could not open file", "err"],
      ["accepting", "out"],
    ],
  );
});

test("タイムスタンプの無い行は空 ts として行全体を text に保持すること", () => {
  assert.deepEqual(parseLogs("plainline", ""), [{ ts: "", text: "plainline", stream: "out" }]);
});

// Spec: the docker target (context / DOCKER_HOST) is classified so the UI can say
// when stop / restart would hit another machine.

test("エンドポイントが unix ソケット・名前付きパイプ・未指定のとき、手元（ローカル）と判定すること", () => {
  assert.equal(isLocalDockerHost("unix:///var/run/docker.sock"), true);
  assert.equal(isLocalDockerHost("npipe:////./pipe/docker_engine"), true);
  assert.equal(isLocalDockerHost(""), true);
});

test("エンドポイントが ssh・tcp のとき、遠隔と判定すること", () => {
  assert.equal(isLocalDockerHost("ssh://deploy@prod.example.com"), false);
  assert.equal(isLocalDockerHost("tcp://10.0.0.5:2376"), false);
});

test("docker context inspect の出力から、コンテキスト名とエンドポイントを取り出すこと", () => {
  const out = JSON.stringify([{ Name: "prod", Endpoints: { docker: { Host: "ssh://deploy@prod.example.com" } } }]);
  assert.deepEqual(parseContextInspect(out), { context: "prod", host: "ssh://deploy@prod.example.com" });
});

test("docker context inspect にエンドポイントが無いとき、default とホスト空で返すこと", () => {
  assert.deepEqual(parseContextInspect("[{}]"), { context: "default", host: "" });
});

// Spec: the webview message is untrusted, so the docker subcommand and the container
// id are checked on the host before anything reaches the docker CLI.

test("許可リスト外の操作（rm など）のとき、docker を呼ぶ前に拒否すること", async () => {
  await assert.rejects(containerAction("abc", "rm" as never, "demo"), /Invalid container action/);
  await assert.rejects(containerAction("abc", "kill" as never, "demo"), /Invalid container action/);
});

test("コンテナ id がオプションやシェルの文字を含むとき、docker を呼ぶ前に拒否すること", async () => {
  await assert.rejects(containerAction("--all", "stop", "demo"), /Invalid container id/);
  await assert.rejects(containerAction("a; rm -rf /", "stop", "demo"), /Invalid container id/);
});

// Spec: stop/start/restart and logs act only on containers of the open project's
// Compose project; other containers on the same host are out of reach.

const ctr = (id: string, name: string) => ({
  id,
  name,
  image: "x",
  ports: "",
  state: "running",
  status: "",
  service: "",
});
const projectContainers = [ctr("a".repeat(64), "shop-web-1"), ctr("b".repeat(64), "shop-db-1")];

test("コンテナ id か名前がプロジェクトの一覧にあるとき、その完全な id に解決すること", () => {
  assert.equal(resolveProjectContainer("a".repeat(64), projectContainers), "a".repeat(64));
  assert.equal(resolveProjectContainer("shop-db-1", projectContainers), "b".repeat(64));
});

test("コンテナ id か名前がプロジェクトの一覧に無いとき、解決しないこと", () => {
  assert.equal(resolveProjectContainer("other-project-web-1", projectContainers), undefined);
  assert.equal(resolveProjectContainer("c".repeat(64), projectContainers), undefined);
  assert.equal(resolveProjectContainer("shop", projectContainers), undefined);
  assert.equal(resolveProjectContainer("a", projectContainers), undefined);
});

test("ログのコンテナ id がオプションの形のとき、docker を呼ぶ前に拒否すること", async () => {
  await assert.rejects(containerLogs("--all", "demo"), /Invalid container id/);
});

test("プロジェクト外のコンテナを指すとき、docker の停止・ログ取得を実行せずに拒否すること", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bs-fake-docker-"));
  const log = join(dir, "calls.log");
  const insideId = "a".repeat(64);
  const psLine = JSON.stringify({ ID: insideId, Names: "shop-web-1", Image: "x", State: "running", Labels: "" });
  writeFileSync(
    join(dir, "docker"),
    `#!/bin/sh\necho "$@" >> "${log}"\nif [ "$1" = ps ]; then echo '${psLine}'; fi\n`,
    { mode: 0o755 },
  );
  const savedPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${savedPath}`;
  setTrustCheck(() => true);
  try {
    await assert.rejects(containerAction("other-project-web-1", "stop", "shop"), /not part of the project/);
    await assert.rejects(containerLogs("other-project-web-1", "shop"), /not part of the project/);
    await containerAction("shop-web-1", "stop", "shop");
    const calls = readFileSync(log, "utf8").trim().split("\n");
    assert.ok(calls.every((c) => !c.includes("other-project")));
    assert.ok(calls.includes(`stop ${insideId}`), "プロジェクト内のコンテナは完全な id で停止すること");
    assert.equal(calls.filter((c) => c.startsWith("stop ")).length, 1);
  } finally {
    process.env.PATH = savedPath;
    setTrustCheck(() => false);
    rmSync(dir, { recursive: true, force: true });
  }
});
