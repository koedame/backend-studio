import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWrangler, parseVercel, parseFly, classifyDevVars, foldDevVars, withWorkerSecrets } from "./platform.ts";

test("wrangler のバインディング・ルート・cron・vars を種別付きで取り出すこと", () => {
  const toml = {
    name: "api",
    compatibility_date: "2025-01-01",
    hyperdrive: [{ binding: "DB", id: "abc" }],
    r2_buckets: [{ binding: "R2", bucket_name: "assets" }],
    services: [{ binding: "JOBS_WORKER", service: "jobs" }],
    queues: {
      producers: [{ binding: "JOBS", queue: "jobs-queue" }],
      consumers: [{ queue: "jobs-queue", dead_letter_queue: "jobs-dlq" }],
    },
    vars: { LOG_LEVEL: "info" },
    triggers: { crons: ["0 3 * * *"] },
    routes: [{ pattern: "example.com", custom_domain: true }],
  };
  const cfg = parseWrangler(toml, "wrangler.toml");
  assert.ok(cfg);
  assert.equal(cfg.platform, "cloudflare");
  assert.equal(cfg.service, "api");
  assert.equal(cfg.runtime, "2025-01-01");
  const def = cfg.environments[0];
  assert.equal(def.name, "default");
  assert.deepEqual(
    def.bindings.find((b) => b.kind === "hyperdrive"),
    { kind: "hyperdrive", name: "DB", target: "abc" },
  );
  assert.deepEqual(
    def.bindings.find((b) => b.kind === "bucket"),
    { kind: "bucket", name: "R2", target: "assets" },
  );
  assert.deepEqual(
    def.bindings.find((b) => b.kind === "queue"),
    { kind: "queue", name: "JOBS", target: "jobs-queue" },
  );
  assert.deepEqual(
    def.bindings.find((b) => b.kind === "queue-consumer"),
    { kind: "queue-consumer", name: "jobs-queue", target: "jobs-dlq" },
  );
  assert.deepEqual(def.vars, [["LOG_LEVEL", "info"]]);
  assert.deepEqual(def.crons, ["0 3 * * *"]);
  assert.deepEqual(def.routes, [{ pattern: "example.com", detail: "custom domain" }]);
});

test("wrangler の [env.<name>] を別環境として取り出すこと", () => {
  const toml = {
    name: "api",
    r2_buckets: [{ binding: "R2", bucket_name: "assets" }],
    env: {
      staging: {
        r2_buckets: [{ binding: "R2", bucket_name: "assets-staging" }],
        routes: [{ pattern: "staging.example.com", custom_domain: true }],
      },
      production: { r2_buckets: [{ binding: "R2", bucket_name: "assets-prod" }] },
    },
  };
  const cfg = parseWrangler(toml, "wrangler.toml")!;
  assert.deepEqual(
    cfg.environments.map((e) => e.name),
    ["default", "staging", "production"],
  );
  assert.equal(cfg.environments[1].bindings[0].target, "assets-staging");
  assert.equal(cfg.environments[1].routes[0].pattern, "staging.example.com");
});

test("vercel の crons・rewrites・env・regions を取り出すこと", () => {
  const json = {
    name: "web",
    regions: ["hnd1", "iad1"],
    crons: [{ path: "/api/cron", schedule: "0 8 * * *" }],
    rewrites: [{ source: "/old", destination: "/new" }],
    env: { NEXT_PUBLIC_API: "https://api.example.com" },
  };
  const cfg = parseVercel(json, "vercel.json")!;
  assert.equal(cfg.platform, "vercel");
  assert.equal(cfg.service, "web");
  assert.equal(cfg.runtime, "hnd1, iad1");
  const def = cfg.environments[0];
  assert.deepEqual(def.crons, ["0 8 * * *"]);
  assert.deepEqual(def.routes, [{ pattern: "/old", detail: "rewrite → /new" }]);
  assert.deepEqual(def.vars, [["NEXT_PUBLIC_API", "https://api.example.com"]]);
});

test("fly の app・env・mounts・services(ports) を取り出すこと", () => {
  const toml = {
    app: "my-app",
    primary_region: "nrt",
    env: { PORT: "8080" },
    mounts: [{ source: "data", destination: "/var/lib/data" }],
    services: [{ internal_port: 8080, protocol: "tcp" }],
  };
  const cfg = parseFly(toml, "fly.toml")!;
  assert.equal(cfg.platform, "fly");
  assert.equal(cfg.service, "my-app");
  assert.equal(cfg.runtime, "nrt");
  const def = cfg.environments[0];
  assert.deepEqual(def.bindings, [{ kind: "mount", name: "data", target: "/var/lib/data" }]);
  assert.deepEqual(def.vars, [["PORT", "8080"]]);
  assert.deepEqual(def.routes, [{ pattern: ":8080", detail: "tcp" }]);
});

test("非オブジェクト入力は null を返すこと", () => {
  assert.equal(parseWrangler(null, "wrangler.toml"), null);
  assert.equal(parseVercel("oops", "vercel.json"), null);
  assert.equal(parseFly(42, "fly.toml"), null);
});

/* ---------------------------------------- Cloudflare Worker secrets (.dev.vars) */

test(".dev.vars は default 環境・非テンプレートに分類されること", () => {
  assert.deepEqual(classifyDevVars(".dev.vars"), { env: "default", template: false });
});

test(".dev.vars.production は production 環境に分類されること", () => {
  assert.deepEqual(classifyDevVars(".dev.vars.production"), { env: "production", template: false });
});

test(".dev.vars.example はテンプレートかつ default 環境に分類されること", () => {
  assert.deepEqual(classifyDevVars(".dev.vars.example"), { env: "default", template: true });
});

test(".dev.vars.production.example は production 環境のテンプレートに分類されること", () => {
  assert.deepEqual(classifyDevVars(".dev.vars.production.example"), { env: "production", template: true });
});

test(".dev.vars でないファイル名は null を返すこと", () => {
  assert.equal(classifyDevVars(".env"), null);
  assert.equal(classifyDevVars("wrangler.toml"), null);
  assert.equal(classifyDevVars(".dev.vars."), null); // 末尾に環境名が無く不正
});

test(".dev.vars の各キーが、ローカル値ありのシークレットとして畳まれること", () => {
  const out = foldDevVars([{ env: "default", template: false, vars: { API_TOKEN: "abc", DB_URL: "postgres://x" } }]);
  assert.deepEqual(out.default, [
    { name: "API_TOKEN", value: "abc", inLocal: true, inTemplate: false },
    { name: "DB_URL", value: "postgres://x", inLocal: true, inTemplate: false },
  ]);
});

test("テンプレートのみに存在するキーは、inTemplate のみ立ちローカル値なしになること（Partial 状態）", () => {
  const out = foldDevVars([{ env: "default", template: true, vars: { SENTRY_DSN: "https://example" } }]);
  assert.deepEqual(out.default, [{ name: "SENTRY_DSN", value: "", inLocal: false, inTemplate: true }]);
});

test("ローカルのみに存在しテンプレートに無いキーは、inTemplate が false のままになること（テンプレ未記載）", () => {
  const out = foldDevVars([{ env: "default", template: false, vars: { LEGACY_TOKEN: "v" } }]);
  assert.deepEqual(out.default, [{ name: "LEGACY_TOKEN", value: "v", inLocal: true, inTemplate: false }]);
});

test("同じキーがローカルとテンプレート両方にあるとき、両フラグが立ちローカル値が保持されること（リグレッション: テンプレが実値を潰さない）", () => {
  const out = foldDevVars([
    { env: "default", template: true, vars: { API_TOKEN: "ignored-placeholder" } },
    { env: "default", template: false, vars: { API_TOKEN: "real-dev-value" } },
  ]);
  assert.deepEqual(out.default, [{ name: "API_TOKEN", value: "real-dev-value", inLocal: true, inTemplate: true }]);
});

test("withWorkerSecrets は一致する環境にシークレットを設定すること", () => {
  const cfg = parseWrangler({ name: "api", env: { production: {} } }, "wrangler.toml")!;
  withWorkerSecrets(cfg, {
    default: [{ name: "A", value: "1", inLocal: true, inTemplate: true }],
    production: [{ name: "B", value: "", inLocal: false, inTemplate: true }],
  });
  assert.deepEqual(cfg.environments.find((e) => e.name === "default")!.secrets, [
    { name: "A", value: "1", inLocal: true, inTemplate: true },
  ]);
  assert.deepEqual(cfg.environments.find((e) => e.name === "production")!.secrets, [
    { name: "B", value: "", inLocal: false, inTemplate: true },
  ]);
});

test("wrangler に宣言の無い環境の .dev.vars.<env> は、シークレットのみの環境として追加されること", () => {
  const cfg = parseWrangler({ name: "api" }, "wrangler.toml")!;
  assert.equal(cfg.environments.length, 1); // default のみ
  withWorkerSecrets(cfg, { preview: [{ name: "PREVIEW_KEY", value: "p", inLocal: true, inTemplate: false }] });
  const preview = cfg.environments.find((e) => e.name === "preview")!;
  assert.deepEqual(preview.secrets, [{ name: "PREVIEW_KEY", value: "p", inLocal: true, inTemplate: false }]);
  assert.deepEqual(preview.bindings, []);
});
