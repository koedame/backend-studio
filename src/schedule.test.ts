import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCrontab,
  parseGithubSchedules,
  parseWranglerCrons,
  parseVercelCrons,
  parseK8sCronJobs,
} from "./schedule.ts";

test("crontab の行を式とコマンドに分け、先頭コメントをラベルにすること", () => {
  const text = [
    "# Rotate logs nightly",
    "0 2 * * * /usr/local/bin/rotate-logs --keep 7",
    "",
    "*/5 * * * * curl -s http://localhost/health",
  ].join("\n");
  const jobs = parseCrontab(text, "crontab");
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0], {
    expr: "0 2 * * *",
    command: "/usr/local/bin/rotate-logs --keep 7",
    name: "Rotate logs nightly",
    source: "crontab",
    file: "crontab",
    tz: "local",
  });
  assert.equal(jobs[1].expr, "*/5 * * * *");
  assert.equal(jobs[1].name, ""); // blank line cleared the comment
});

test("crontab の CRON_TZ がそれ以降の行のタイムゾーンになり、他の ENV 代入は無視されること", () => {
  const text = ["SHELL=/bin/bash", "CRON_TZ=Asia/Tokyo", "0 9 * * 1 backup.sh"].join("\n");
  const jobs = parseCrontab(text, "crontab");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].tz, "Asia/Tokyo");
  assert.equal(jobs[0].command, "backup.sh");
});

test("crontab の @macro 行を扱えること", () => {
  const jobs = parseCrontab("@daily /opt/app/cleanup", "crontab");
  assert.deepEqual(jobs, [
    { expr: "@daily", command: "/opt/app/cleanup", name: "", source: "crontab", file: "crontab", tz: "local" },
  ]);
});

test("GitHub Actions の on.schedule から個々の cron を取り出すこと（Norway 問題対応）", () => {
  // YAML 1.1 parses bareword `on` as boolean true → key "true".
  const wf = { name: "Nightly", true: { schedule: [{ cron: "0 0 * * *" }, { cron: "30 6 * * 1" }] } };
  const jobs = parseGithubSchedules(wf, ".github/workflows/nightly.yml");
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].expr, "0 0 * * *");
  assert.equal(jobs[0].name, "Nightly");
  assert.equal(jobs[0].tz, "UTC");
  assert.equal(jobs[0].source, "github");
});

test("schedule の無い GitHub ワークフローは空配列になること", () => {
  assert.deepEqual(parseGithubSchedules({ name: "CI", on: { push: {} } }, "ci.yml"), []);
});

test("wrangler の triggers.crons を取り、環境間の重複式を1回に畳むこと", () => {
  const toml = {
    name: "jobs",
    triggers: { crons: ["0 3 * * *", "*/15 * * * *"] },
    env: {
      staging: { triggers: { crons: ["0 3 * * *", "*/15 * * * *"] } },
      production: { triggers: { crons: ["0 3 * * *", "*/15 * * * *"] } },
    },
  };
  const jobs = parseWranglerCrons(toml, "apps/jobs/wrangler.toml");
  assert.deepEqual(
    jobs.map((j) => j.expr),
    ["0 3 * * *", "*/15 * * * *"],
  );
  assert.equal(jobs[0].name, "jobs");
  assert.equal(jobs[0].tz, "UTC");
});

test("vercel.json の crons から式とパスを取り出すこと", () => {
  const json = { crons: [{ path: "/api/cron/digest", schedule: "0 8 * * *" }] };
  const jobs = parseVercelCrons(json, "vercel.json");
  assert.deepEqual(jobs, [
    {
      expr: "0 8 * * *",
      command: "/api/cron/digest",
      name: "/api/cron/digest",
      source: "vercel",
      file: "vercel.json",
      tz: "UTC",
    },
  ]);
});

test("k8s CronJob から schedule・timeZone・コンテナコマンドを取り出すこと", () => {
  const doc = {
    kind: "CronJob",
    metadata: { name: "report-builder" },
    spec: {
      schedule: "0 1 * * *",
      timeZone: "America/New_York",
      jobTemplate: {
        spec: {
          template: { spec: { containers: [{ image: "report:1", command: ["/bin/report"], args: ["--full"] }] } },
        },
      },
    },
  };
  const jobs = parseK8sCronJobs([doc], "k8s/cronjobs.yaml");
  assert.deepEqual(jobs, [
    {
      expr: "0 1 * * *",
      command: "/bin/report --full",
      name: "report-builder",
      source: "kubernetes",
      file: "k8s/cronjobs.yaml",
      tz: "America/New_York",
    },
  ]);
});

test("CronJob 以外の k8s ドキュメントは無視し、timeZone 省略時は UTC になること", () => {
  const docs = [
    { kind: "Deployment", metadata: { name: "web" } },
    {
      kind: "CronJob",
      metadata: { name: "ping" },
      spec: {
        schedule: "*/10 * * * *",
        jobTemplate: { spec: { template: { spec: { containers: [{ image: "ping:latest" }] } } } },
      },
    },
  ];
  const jobs = parseK8sCronJobs(docs, "k8s.yaml");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].name, "ping");
  assert.equal(jobs[0].command, "ping:latest");
  assert.equal(jobs[0].tz, "UTC");
});
