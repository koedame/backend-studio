import test from "node:test";
import assert from "node:assert/strict";
import { lintWorkflow, cronRunsPerHour, type LintWorkflow } from "./workflow-lint.ts";

const step = (uses = "", withEntries: [string, string][] = []) => ({ uses, with: withEntries });
const job = (
  id: string,
  opts: Partial<{ runsOn: string; timeout: string; permissions: boolean; steps: ReturnType<typeof step>[] }> = {},
) => ({
  id,
  name: id,
  runsOn: opts.runsOn ?? "ubuntu-latest",
  steps: opts.steps ?? [],
  timeout: opts.timeout ?? "",
  permissions: opts.permissions ?? false,
});
const wf = (opts: Partial<LintWorkflow> = {}): LintWorkflow => ({
  provider: opts.provider,
  triggers: opts.triggers ?? [{ event: "push" }],
  jobs: opts.jobs ?? [job("build")],
  concurrency: opts.concurrency ?? false,
  permissions: opts.permissions ?? false,
  crons: opts.crons ?? [],
});

const codes = (w: LintWorkflow) => lintWorkflow(w).map((x) => x.code);

// --- timeout (the billing trap this lint set started from) ----------------------

test("ジョブに timeout-minutes が無いとき、no-timeout を出すこと（既定 360 分課金の防止）", () => {
  const warns = lintWorkflow(wf({ jobs: [job("build")] }));
  const w = warns.find((x) => x.code === "no-timeout");
  assert.ok(w);
  assert.equal(w!.jobId, "build");
});

test("timeout-minutes があるとき（式 ${{ }} でも）、no-timeout を出さないこと", () => {
  assert.ok(!codes(wf({ jobs: [job("a", { timeout: "30" })] })).includes("no-timeout"));
  assert.ok(!codes(wf({ jobs: [job("a", { timeout: "${{ inputs.timeout }}" })] })).includes("no-timeout"));
});

// --- concurrency ----------------------------------------------------------------

test("push/pull_request トリガーで concurrency が無いとき、no-concurrency を出すこと", () => {
  assert.ok(codes(wf({ triggers: [{ event: "push" }] })).includes("no-concurrency"));
});

test("concurrency があるとき・schedule/dispatch のみのとき、no-concurrency を出さないこと", () => {
  assert.ok(!codes(wf({ concurrency: true })).includes("no-concurrency"));
  assert.ok(
    !codes(wf({ triggers: [{ event: "schedule" }, { event: "workflow_dispatch" }] })).includes("no-concurrency"),
  );
});

// --- cron frequency ---------------------------------------------------------------

test("cronRunsPerHour が * / */n / リスト / 範囲を数え、未知の構文は null（推測しない）を返すこと", () => {
  assert.equal(cronRunsPerHour("* * * * *"), 60);
  assert.equal(cronRunsPerHour("*/5 * * * *"), 12);
  assert.equal(cronRunsPerHour("0,15,30,45 * * * *"), 4);
  assert.equal(cronRunsPerHour("0-30/10 2 * * *"), 4);
  assert.equal(cronRunsPerHour("0 2 * * *"), 1);
  assert.equal(cronRunsPerHour("@hourly"), null);
});

test("毎時5回以上の cron は high-freq-cron を出し、15分間隔以下なら出さないこと", () => {
  assert.ok(codes(wf({ crons: ["*/5 * * * *"] })).includes("high-freq-cron"));
  assert.ok(codes(wf({ crons: ["* * * * *"] })).includes("high-freq-cron"));
  assert.ok(!codes(wf({ crons: ["*/15 * * * *"] })).includes("high-freq-cron"));
  assert.ok(!codes(wf({ crons: ["0 0 * * *"] })).includes("high-freq-cron"));
});

// --- pull_request_target + PR head checkout (pwn request) -----------------------

test("pull_request_target で PR head を checkout するとき、prt-checkout をそのステップに出すこと", () => {
  const w = wf({
    triggers: [{ event: "pull_request_target" }],
    jobs: [
      job("audit", {
        timeout: "10",
        steps: [step("actions/checkout@v4", [["ref", "${{ github.event.pull_request.head.sha }}"]])],
      }),
    ],
  });
  const found = lintWorkflow(w).find((x) => x.code === "prt-checkout");
  assert.ok(found);
  assert.equal(found!.jobId, "audit");
  assert.equal(found!.stepIndex, 0);
});

test("pull_request_target でも base を checkout（ref 指定なし）なら prt-checkout を出さないこと", () => {
  const w = wf({
    triggers: [{ event: "pull_request_target" }],
    jobs: [job("a", { steps: [step("actions/checkout@v4")] })],
  });
  assert.ok(!codes(w).includes("prt-checkout"));
});

test("通常の pull_request で head を checkout しても prt-checkout を出さないこと（secrets 無しで安全）", () => {
  const w = wf({
    triggers: [{ event: "pull_request" }],
    jobs: [job("a", { steps: [step("actions/checkout@v4", [["ref", "${{ github.event.pull_request.head.sha }}"]])] })],
  });
  assert.ok(!codes(w).includes("prt-checkout"));
});

// --- self-hosted runner on PRs ---------------------------------------------------

test("pull_request トリガーのジョブが self-hosted ランナーのとき、self-hosted-pr を出すこと", () => {
  const w = wf({ triggers: [{ event: "pull_request" }], jobs: [job("a", { runsOn: "self-hosted, linux" })] });
  assert.ok(codes(w).includes("self-hosted-pr"));
});

test("push のみのとき・GitHub ホストランナーのとき、self-hosted-pr を出さないこと", () => {
  assert.ok(
    !codes(wf({ triggers: [{ event: "push" }], jobs: [job("a", { runsOn: "self-hosted" })] })).includes(
      "self-hosted-pr",
    ),
  );
  assert.ok(
    !codes(wf({ triggers: [{ event: "pull_request" }], jobs: [job("a", { runsOn: "ubuntu-latest" })] })).includes(
      "self-hosted-pr",
    ),
  );
});

// --- branch-pinned third-party actions -------------------------------------------

test("サードパーティアクションがブランチ参照（@main 等）のとき、branch-pinned-action を出すこと", () => {
  const w = wf({ jobs: [job("a", { steps: [step("someorg/lint-action@main")] })] });
  const found = lintWorkflow(w).find((x) => x.code === "branch-pinned-action");
  assert.ok(found);
  assert.equal(found!.vars.ref, "main");
});

test("バージョンタグ / SHA 固定・actions/ 公式・ローカル / docker アクションは branch-pinned-action を出さないこと", () => {
  for (const uses of [
    "someorg/x@v4",
    "someorg/x@v4.1.1",
    "someorg/x@8f4b7f84864484a7bf31766abe9204da3cbe65b3",
    "actions/checkout@main",
    "./local-action",
    "docker://alpine:3",
  ]) {
    assert.ok(!codes(wf({ jobs: [job("a", { steps: [step(uses)] })] })).includes("branch-pinned-action"), uses);
  }
});

// --- permissions -----------------------------------------------------------------

test("permissions がワークフローにもジョブにも無いとき、no-permissions を出すこと", () => {
  assert.ok(codes(wf()).includes("no-permissions"));
});

test("ワークフロー直下、または全ジョブが permissions を持つとき、no-permissions を出さないこと", () => {
  assert.ok(!codes(wf({ permissions: true })).includes("no-permissions"));
  assert.ok(
    !codes(wf({ jobs: [job("a", { permissions: true }), job("b", { permissions: true })] })).includes("no-permissions"),
  );
});

// --- provider gating ------------------------------------------------------------

test("provider が cloudbuild のとき、GitHub 固有の警告（no-timeout / no-permissions）を一切出さないこと", () => {
  // The same shape that fires no-timeout + no-permissions for GitHub must be
  // silent for Cloud Build — emitting GitHub-worded warnings on it would be wrong.
  assert.deepEqual(lintWorkflow(wf({ provider: "cloudbuild" })), []);
  assert.ok(codes(wf({ provider: "github" })).includes("no-timeout"));
  assert.ok(codes(wf()).includes("no-timeout")); // provider 省略時は github 扱い（後方互換）
});
