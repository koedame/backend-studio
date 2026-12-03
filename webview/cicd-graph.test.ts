import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCicdGraph, type GraphWorkflow } from "./cicd-graph.ts";

const wf = (over: Partial<GraphWorkflow>): GraphWorkflow => ({
  path: ".github/workflows/x.yml",
  name: "X",
  triggers: [],
  jobs: [],
  ...over,
});

const step = (s: Partial<{ uses: string; run: string }>) => ({ uses: "", run: "", ...s });

test("on.workflow_run の宣言から、名前一致のワークフローへ宣言エッジ（非推定）を張ること", () => {
  const g = buildCicdGraph([
    wf({ path: "a.yml", name: "Build" }),
    wf({ path: "b.yml", name: "Verify", workflowRun: ["Build"] }),
  ]);
  assert.deepEqual(g.edges, [{ from: "a.yml", to: "b.yml", kind: "workflow_run", inferred: false }]);
});

test("workflow_run が未知の名前を指すとき、推測せずエッジを張らないこと", () => {
  const g = buildCicdGraph([wf({ path: "b.yml", name: "Verify", workflowRun: ["Nope"] })]);
  assert.equal(g.edges.length, 0);
});

test("gh release create を含む run ステップから、on: release の全ワークフローへ推定エッジを張ること", () => {
  const g = buildCicdGraph([
    wf({
      path: "release.yml",
      name: "Release",
      jobs: [{ steps: [step({ run: "gh release create v1.0.0 --notes x" })] }],
    }),
    wf({ path: "docker.yml", name: "Docker", triggers: [{ event: "release", detail: "types: published" }] }),
    wf({ path: "npm.yml", name: "NPM", triggers: [{ event: "release", detail: "" }] }),
    wf({ path: "ci.yml", name: "CI", triggers: [{ event: "push", detail: "" }] }),
  ]);
  const rel = g.edges.filter((e) => e.kind === "release");
  assert.deepEqual(rel.map((e) => `${e.from}->${e.to}`).sort(), ["release.yml->docker.yml", "release.yml->npm.yml"]);
  assert.ok(rel.every((e) => e.inferred));
});

test("既知の release 系 action（softprops/action-gh-release 等）の uses も release 作成として扱うこと", () => {
  const g = buildCicdGraph([
    wf({ path: "release.yml", name: "Release", jobs: [{ steps: [step({ uses: "softprops/action-gh-release@v2" })] }] }),
    wf({ path: "docker.yml", name: "Docker", triggers: [{ event: "release", detail: "" }] }),
  ]);
  assert.equal(g.edges.length, 1);
  assert.equal(g.edges[0].kind, "release");
});

test("release を作るワークフロー自身が on: release を持つとき、自己エッジを張らないこと", () => {
  const g = buildCicdGraph([
    wf({
      path: "release.yml",
      name: "Release",
      triggers: [{ event: "release", detail: "" }],
      jobs: [{ steps: [step({ run: "gh release create v1" })] }],
    }),
  ]);
  assert.equal(g.edges.length, 0);
});

test("gh workflow run <file> のステップから、basename 一致のワークフローへ推定エッジを張ること", () => {
  const g = buildCicdGraph([
    wf({
      path: ".github/workflows/retry.yml",
      name: "Retry",
      jobs: [{ steps: [step({ run: "gh workflow run deploy.yml --ref main" })] }],
    }),
    wf({
      path: ".github/workflows/deploy.yml",
      name: "Deploy",
      triggers: [{ event: "workflow_dispatch", detail: "" }],
    }),
  ]);
  assert.deepEqual(g.edges, [
    { from: ".github/workflows/retry.yml", to: ".github/workflows/deploy.yml", kind: "dispatch", inferred: true },
  ]);
});

test('gh workflow run "名前"（引用符付きワークフロー名）も解決すること', () => {
  const g = buildCicdGraph([
    wf({ path: "a.yml", name: "A", jobs: [{ steps: [step({ run: 'gh workflow run "Deploy Things"' })] }] }),
    wf({ path: "b.yml", name: "Deploy Things" }),
  ]);
  assert.equal(g.edges.length, 1);
  assert.equal(g.edges[0].kind, "dispatch");
});

test("同名ワークフローが複数あるとき、name 解決は曖昧なのでエッジを張らないこと", () => {
  const g = buildCicdGraph([
    wf({ path: "a.yml", name: "Dup" }),
    wf({ path: "b.yml", name: "Dup" }),
    wf({ path: "c.yml", name: "C", workflowRun: ["Dup"] }),
  ]);
  assert.equal(g.edges.length, 0);
});

test("外部トリガーはエッジでなくノードのチップになり、tags 付き push は tag に分類されること", () => {
  const g = buildCicdGraph([
    wf({
      path: "release.yml",
      name: "Release",
      triggers: [
        { event: "push", detail: "tags: v*" },
        { event: "workflow_dispatch", detail: "" },
      ],
    }),
    wf({
      path: "ci.yml",
      name: "CI",
      triggers: [
        { event: "push", detail: "branches: main" },
        { event: "pull_request", detail: "" },
        { event: "schedule", detail: "0 3 * * *" },
      ],
    }),
  ]);
  assert.deepEqual(
    g.nodes[0].entries.map((e) => e.kind),
    ["tag", "manual"],
  );
  assert.deepEqual(
    g.nodes[1].entries.map((e) => e.kind),
    ["push", "pr", "cron"],
  );
  assert.equal(g.edges.length, 0);
});

test("workflow_run / workflow_call トリガーはチップにしないこと（エッジ・内部呼び出しで表現される）", () => {
  const g = buildCicdGraph([
    wf({
      path: "b.yml",
      name: "B",
      triggers: [
        { event: "workflow_run", detail: "" },
        { event: "workflow_call", detail: "" },
      ],
    }),
  ]);
  assert.equal(g.nodes[0].entries.length, 0);
});

test("同じ from/to/kind のエッジは重複させないこと（複数ステップが同じ対象を呼ぶケース）", () => {
  const g = buildCicdGraph([
    wf({
      path: "a.yml",
      name: "A",
      jobs: [{ steps: [step({ run: "gh workflow run b.yml" }), step({ run: "gh workflow run b.yml --ref x" })] }],
    }),
    wf({ path: "b.yml", name: "B" }),
  ]);
  assert.equal(g.edges.length, 1);
});
