import test from "node:test";
import assert from "node:assert/strict";
import { buildPlatformGraph, envNames } from "./platform-graph.ts";
import type { PlatformConfig, PlatformEnv } from "./platform-view.ts";

const env = (name: string, over: Partial<PlatformEnv> = {}): PlatformEnv => ({
  name,
  bindings: [],
  routes: [],
  crons: [],
  vars: [],
  secrets: [],
  ...over,
});

const CONFIGS: PlatformConfig[] = [
  {
    platform: "cloudflare",
    file: "apps/web/wrangler.toml",
    service: "web",
    runtime: "2025-01-01",
    environments: [
      env("default", {
        bindings: [
          { kind: "hyperdrive", name: "DB", target: "0123" },
          { kind: "bucket", name: "R2", target: "assets" },
          { kind: "queue", name: "JOBS", target: "jobs-queue" },
          { kind: "service", name: "JOBS_WORKER", target: "jobs" },
        ],
        routes: [{ pattern: "example.com/*" }, { pattern: "www.example.com/*" }],
      }),
      env("production", { bindings: [{ kind: "bucket", name: "R2", target: "assets-prod" }] }),
    ],
  },
  {
    platform: "cloudflare",
    file: "apps/jobs/wrangler.toml",
    service: "jobs",
    runtime: "2025-01-01",
    environments: [
      env("default", {
        bindings: [
          { kind: "queue-consumer", name: "jobs-queue", target: "jobs-dlq" },
          { kind: "bucket", name: "R2", target: "assets" },
        ],
        crons: ["0 3 * * *"],
      }),
    ],
  },
];

test("プロデューサとコンシューマが同じキューを指すとき、1 ノードに合流して service→queue→service の流れになること", () => {
  const g = buildPlatformGraph(CONFIGS, "default");
  const queueNodes = g.nodes.filter((n) => n.kind === "queue");
  assert.deepEqual(queueNodes.map((n) => n.label).sort(), ["jobs-dlq", "jobs-queue"]);
  assert.ok(g.edges.some((e) => e.from === "svc:cloudflare:web" && e.to === "queue:jobs-queue" && e.label === "JOBS"));
  assert.ok(
    g.edges.some((e) => e.from === "queue:jobs-queue" && e.to === "svc:cloudflare:jobs" && e.label === "consumer"),
  );
  assert.ok(g.edges.some((e) => e.from === "queue:jobs-queue" && e.to === "queue:jobs-dlq" && e.label === "DLQ"));
});

test("service binding は内部サービスへのエッジになり、external フラグが立たないこと", () => {
  const g = buildPlatformGraph(CONFIGS, "default");
  const jobs = g.nodes.find((n) => n.id === "svc:cloudflare:jobs")!;
  assert.equal(jobs.external, undefined); // jobs の config があるので内部
  assert.ok(
    g.edges.some((e) => e.from === "svc:cloudflare:web" && e.to === "svc:cloudflare:jobs" && e.label === "JOBS_WORKER"),
  );
});

test("config の無いサービスへの binding は external なサービスノードを作ること", () => {
  const g = buildPlatformGraph(
    [
      {
        platform: "cloudflare",
        file: "wrangler.toml",
        service: "web",
        runtime: "",
        environments: [env("default", { bindings: [{ kind: "service", name: "AUTH", target: "auth-worker" }] })],
      },
    ],
    "default",
  );
  assert.equal(g.nodes.find((n) => n.id === "svc:cloudflare:auth-worker")!.external, true);
});

test("別プラットフォームの同名サービスは別ノードになること（リグレッション: vercel の web が cloudflare の web に合流していた）", () => {
  const g = buildPlatformGraph(
    [
      { platform: "cloudflare", file: "wrangler.toml", service: "web", runtime: "", environments: [env("default")] },
      { platform: "vercel", file: "vercel.json", service: "web", runtime: "", environments: [env("default")] },
    ],
    "default",
  );
  assert.equal(g.nodes.filter((n) => n.kind === "service").length, 2);
});

test("hyperdrive はターゲットが不透明 ID なので binding 名をラベルにすること", () => {
  const g = buildPlatformGraph(CONFIGS, "default");
  const hd = g.nodes.find((n) => n.kind === "hyperdrive")!;
  assert.equal(hd.label, "DB");
});

test("同じバケットを 2 サービスが使うとき、ノードは 1 つでエッジが 2 本になること", () => {
  const g = buildPlatformGraph(CONFIGS, "default");
  assert.equal(g.nodes.filter((n) => n.kind === "bucket").length, 1);
  assert.equal(g.edges.filter((e) => e.to === "bucket:assets").length, 2);
});

test("routes があるとき internet 入口ノードからサービスへ +N 付きラベルのエッジを引くこと", () => {
  const g = buildPlatformGraph(CONFIGS, "default");
  assert.ok(g.nodes.some((n) => n.id === "internet"));
  const e = g.edges.find((x) => x.from === "internet" && x.to === "svc:cloudflare:web")!;
  assert.equal(e.label, "example.com/* +1");
});

test("選択した環境を宣言しない config はそのビューから除外されること（wrangler env は継承しない）", () => {
  const g = buildPlatformGraph(CONFIGS, "production");
  // wrangler は非 default 環境の worker を <name>-<env> としてデプロイする
  assert.deepEqual(
    g.nodes.filter((n) => n.kind === "service").map((n) => n.label),
    ["web-production"],
  );
  assert.ok(g.edges.some((e) => e.to === "bucket:assets-prod"));
  assert.ok(!g.nodes.some((n) => n.id === "internet")); // production env は routes 未宣言
});

test("環境サフィックス付きの service binding が同環境の別 config に解決され internal になること（リグレッション: staging で external 扱いだった）", () => {
  const g = buildPlatformGraph(
    [
      {
        platform: "cloudflare",
        file: "web/wrangler.toml",
        service: "web",
        runtime: "",
        environments: [env("staging", { bindings: [{ kind: "service", name: "JOBS", target: "jobs-staging" }] })],
      },
      {
        platform: "cloudflare",
        file: "jobs/wrangler.toml",
        service: "jobs",
        runtime: "",
        environments: [env("staging")],
      },
    ],
    "staging",
  );
  const jobs = g.nodes.find((n) => n.id === "svc:cloudflare:jobs-staging")!;
  assert.equal(jobs.external, undefined);
  assert.equal(g.nodes.filter((n) => n.kind === "service").length, 2);
});

test("env ブロックの name 上書きがあるとき、それをデプロイ名として使うこと", () => {
  const g = buildPlatformGraph(
    [
      {
        platform: "cloudflare",
        file: "wrangler.toml",
        service: "web",
        runtime: "",
        environments: [env("production", { serviceName: "web-prod-custom" })],
      },
    ],
    "production",
  );
  assert.deepEqual(
    g.nodes.map((n) => n.label),
    ["web-prod-custom"],
  );
});

test("cron はサービスノードの属性として載ること", () => {
  const g = buildPlatformGraph(CONFIGS, "default");
  assert.deepEqual(g.nodes.find((n) => n.id === "svc:cloudflare:jobs")!.crons, ["0 3 * * *"]);
});

test("envNames は default を先頭に全 config の環境名を集めること", () => {
  assert.deepEqual(envNames(CONFIGS), ["default", "production"]);
});
