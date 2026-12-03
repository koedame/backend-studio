import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorkflow, parseCloudBuild } from "./workflows.ts";

test("name/on/jobs があるとき、トリガーとジョブとステップを取り出すこと", () => {
  const wf = parseWorkflow(".github/workflows/ci.yml", {
    name: "CI",
    on: { push: { branches: ["main"] }, pull_request: {} },
    jobs: {
      build: {
        "runs-on": "ubuntu-latest",
        steps: [{ uses: "actions/checkout@v4" }, { name: "Install", run: "npm ci" }],
      },
      deploy: { "runs-on": "ubuntu-latest", needs: ["build"], steps: [{ run: "echo deploy" }] },
    },
  });
  assert.equal(wf?.name, "CI");
  assert.equal(wf?.provider, "github");
  assert.deepEqual(wf?.triggers, [
    { event: "push", detail: "branches: main" },
    { event: "pull_request", detail: "" },
  ]);
  assert.equal(wf?.jobs.length, 2);
  assert.equal(wf?.jobs[0].id, "build");
  assert.equal(wf?.jobs[0].runsOn, "ubuntu-latest");
  assert.deepEqual(wf?.jobs[0].steps[0], {
    name: "actions/checkout@v4",
    uses: "actions/checkout@v4",
    run: "",
    shell: "",
    with: [],
    env: [],
  });
  assert.equal(wf?.jobs[0].steps[1].name, "Install");
  assert.deepEqual(wf?.jobs[1].needs, ["build"]);
});

test("on が boolean true キーにパースされたとき（YAML1.1 の Norway 問題）、トリガーを拾うこと（リグレッション）", () => {
  // YAML 1.1 parses `on:` as the boolean true; on a JS object that key is "true".
  const wf = parseWorkflow(".github/workflows/ci.yml", { name: "CI", true: ["push", "workflow_dispatch"], jobs: {} });
  assert.deepEqual(wf?.triggers, [
    { event: "push", detail: "" },
    { event: "workflow_dispatch", detail: "" },
  ]);
});

test("on が文字列のとき、単一トリガーにすること", () => {
  const wf = parseWorkflow("x.yml", { on: "push", jobs: {} });
  assert.deepEqual(wf?.triggers, [{ event: "push", detail: "" }]);
});

test("schedule トリガーのとき、cron 式を detail に出すこと", () => {
  const wf = parseWorkflow("x.yml", { on: { schedule: [{ cron: "0 0 * * *" }, { cron: "30 6 * * 1" }] }, jobs: {} });
  assert.deepEqual(wf?.triggers, [{ event: "schedule", detail: "0 0 * * *, 30 6 * * 1" }]);
});

test("runs-on が配列やオブジェクトのとき、文字列に正規化すること", () => {
  assert.equal(
    parseWorkflow("x.yml", { jobs: { j: { "runs-on": ["self-hosted", "linux"], steps: [] } } })?.jobs[0].runsOn,
    "self-hosted, linux",
  );
  assert.equal(
    parseWorkflow("x.yml", { jobs: { j: { "runs-on": { group: "gpu", labels: ["a100"] }, steps: [] } } })?.jobs[0]
      .runsOn,
    "a100",
  );
});

test("ステップに with / env / run があるとき、エントリと本文を保持すること", () => {
  const wf = parseWorkflow("x.yml", {
    jobs: {
      j: {
        steps: [
          { uses: "actions/setup-node@v4", with: { "node-version": 20, cache: "npm" } },
          { name: "Test", run: "npm test\nnpm run lint", env: { CI: true } },
        ],
      },
    },
  });
  const [setup, testStep] = wf!.jobs[0].steps;
  assert.equal(setup.uses, "actions/setup-node@v4");
  assert.deepEqual(setup.with, [
    ["node-version", "20"],
    ["cache", "npm"],
  ]);
  assert.equal(testStep.run, "npm test\nnpm run lint");
  assert.deepEqual(testStep.env, [["CI", "true"]]);
});

test("ステップ名が無く run のとき、最初の行を表示名にすること", () => {
  const wf = parseWorkflow("x.yml", { jobs: { j: { steps: [{ run: "  \nnpm run build\nnpm test" }] } } });
  assert.equal(wf?.jobs[0].steps[0].name, "npm run build");
});

test("name が無いとき、ファイル名（拡張子なし）を名前にすること", () => {
  assert.equal(parseWorkflow(".github/workflows/release.yaml", { jobs: {} })?.name, "release");
});

test("オブジェクトでない（空/不正 YAML）とき、null を返すこと", () => {
  assert.equal(parseWorkflow("x.yml", null), null);
  assert.equal(parseWorkflow("x.yml", "just a string"), null);
});

test("on.workflow_run.workflows のワークフロー名を workflowRun として抽出すること", () => {
  const wf = parseWorkflow("verify.yml", {
    on: { workflow_run: { workflows: ["Release", "Docker"], types: ["completed"] } },
    jobs: {},
  });
  assert.deepEqual(wf?.workflowRun, ["Release", "Docker"]);
});

test("workflow_run の無いワークフローは workflowRun が空配列であること", () => {
  assert.deepEqual(parseWorkflow("ci.yml", { on: "push", jobs: {} })?.workflowRun, []);
});

test("push の tags フィルタがトリガー詳細に出ること（branches が無いとき）", () => {
  const wf = parseWorkflow("release.yml", { on: { push: { tags: ["v*"] } }, jobs: {} });
  assert.equal(wf?.triggers[0].detail, "tags: v*");
});

/* --------------------------------------------------------------- cloud build */

test("cloudbuild の steps があるとき、provider が cloudbuild で単一の build ジョブにステップを展開すること", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [
      { id: "install", name: "node:20", entrypoint: "npm", args: ["ci"] },
      { id: "test", name: "node:20", entrypoint: "npm", args: ["test"], waitFor: ["install"] },
    ],
  });
  assert.equal(wf?.provider, "cloudbuild");
  assert.equal(wf?.jobs.length, 1);
  assert.equal(wf?.jobs[0].id, "build");
  assert.equal(wf?.jobs[0].steps.length, 2);
  assert.equal(wf?.jobs[0].steps[0].name, "install");
  assert.equal(wf?.jobs[0].steps[0].uses, "node:20");
  assert.equal(wf?.jobs[0].steps[0].run, "npm ci");
});

test("cloudbuild のトリガーは常に空であること（トリガーはファイル外で設定される）", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", { steps: [{ name: "node:20" }] });
  assert.deepEqual(wf?.triggers, []);
});

test("cloudbuild の waitFor があるとき、ステップの needs に解決し '-' を除くこと", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [
      { name: "a", waitFor: ["-"] },
      { name: "b", waitFor: ["a", "-"] },
    ],
  });
  assert.deepEqual(wf?.jobs[0].steps[0].needs, []);
  assert.deepEqual(wf?.jobs[0].steps[1].needs, ["a"]);
});

test("cloudbuild の途中ステップが waitFor を省略したとき、Cloud Build の既定どおり直前のステップに依存すること", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [{ id: "a" }, { id: "b" }, { id: "c" }],
  });
  assert.deepEqual(wf?.jobs[0].steps[0].needs, []);
  assert.deepEqual(wf?.jobs[0].steps[1].needs, ["a"]);
  assert.deepEqual(wf?.jobs[0].steps[2].needs, ["b"]);
});

test("cloudbuild の途中ステップが waitFor:['-'] のとき、直前依存を付けずビルド開始と同時に走る（ルート）こと", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [{ id: "a" }, { id: "b", waitFor: ["-"] }],
  });
  assert.deepEqual(wf?.jobs[0].steps[1].needs, []);
});

test('cloudbuild の env が "K=V" 配列のとき、エントリに分解すること', () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [{ name: "node:20", env: ["CI=true", "TOKEN=ab=cd"] }],
  });
  assert.deepEqual(wf?.jobs[0].steps[0].env, [
    ["CI", "true"],
    ["TOKEN", "ab=cd"],
  ]);
});

test("cloudbuild の secretEnv があるとき、値をマスクして env に並べること", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [{ name: "gcloud", secretEnv: ["DEPLOY_TOKEN"] }],
  });
  assert.deepEqual(wf?.jobs[0].steps[0].env, [["DEPLOY_TOKEN", "(secret)"]]);
});

test("cloudbuild のステップに id が無いとき、イメージ名を表示名にすること", () => {
  const wf = parseCloudBuild("cloudbuild.yaml", {
    steps: [{ name: "gcr.io/cloud-builders/docker", args: ["build", "."] }],
  });
  assert.equal(wf?.jobs[0].steps[0].name, "gcr.io/cloud-builders/docker");
  assert.equal(wf?.jobs[0].steps[0].run, "build .");
});

test("steps 配列が無い（Cloud Build でない）とき、null を返すこと", () => {
  assert.equal(parseCloudBuild("cloudbuild.yaml", { jobs: {} }), null);
  assert.equal(parseCloudBuild("cloudbuild.yaml", null), null);
  assert.equal(parseCloudBuild("cloudbuild.yaml", "text"), null);
});
