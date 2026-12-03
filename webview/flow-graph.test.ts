import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFlowGraph, type FlowWorkflow } from "./flow-graph.ts";

const step = (s: Partial<{ name: string; uses: string; run: string; needs: string[] }>) => ({
  name: "",
  uses: "",
  run: "",
  ...s,
});
const cb = (steps: ReturnType<typeof step>[]): FlowWorkflow => ({
  provider: "cloudbuild",
  jobs: [{ id: "build", name: "build", runsOn: "", needs: [], steps }],
});

test("cloudbuild の線形 waitFor のとき、ステップを順に繋ぐチェーンになること", () => {
  const g = buildFlowGraph(
    cb([
      step({ name: "install", uses: "node:20", run: "npm ci" }),
      step({ name: "test", uses: "node:20", run: "npm test", needs: ["install"] }),
      step({ name: "build-image", uses: "gcr.io/cloud-builders/docker", needs: ["test"] }),
      step({ name: "deploy", uses: "cloud-sdk", needs: ["build-image"] }),
    ]),
  );
  assert.equal(g.unit, "step");
  assert.deepEqual(
    g.nodes.map((n) => n.id),
    ["s0", "s1", "s2", "s3"],
  );
  assert.deepEqual(
    g.nodes.map((n) => n.label),
    ["install", "test", "build-image", "deploy"],
  );
  assert.deepEqual(g.edges, [
    { from: "s0", to: "s1" },
    { from: "s1", to: "s2" },
    { from: "s2", to: "s3" },
  ]);
});

test("cloudbuild のステップが needs を持たない（ルート）とき、入ってくるエッジが無いこと", () => {
  const g = buildFlowGraph(
    cb([
      step({ name: "a", uses: "node:20" }),
      step({ name: "b", uses: "node:20" }), // parser-resolved root (e.g. waitFor:['-']) → no needs
    ]),
  );
  assert.deepEqual(g.edges, []);
});

test("cloudbuild の waitFor が並列に分岐するとき、複数ステップが同じ親に繋がること", () => {
  const g = buildFlowGraph(
    cb([
      step({ name: "setup", uses: "node:20" }),
      step({ name: "lint", uses: "node:20", needs: ["setup"] }),
      step({ name: "test", uses: "node:20", needs: ["setup"] }),
    ]),
  );
  assert.deepEqual(g.edges, [
    { from: "s0", to: "s1" },
    { from: "s0", to: "s2" },
  ]);
});

test("cloudbuild に同名ステップがあるとき、needs は直近の同名ステップに解決すること", () => {
  const g = buildFlowGraph(
    cb([
      step({ name: "build", uses: "docker" }),
      step({ name: "build", uses: "docker" }),
      step({ name: "push", uses: "docker", needs: ["build"] }),
    ]),
  );
  // "push" waits on "build" → binds to s1 (nearest prior), not s0.
  assert.deepEqual(g.edges, [{ from: "s1", to: "s2" }]);
});

test("cloudbuild のステップ種別が、uses 無しの run なら run、イメージ指定なら uses になること", () => {
  const g = buildFlowGraph(
    cb([step({ name: "lint", run: "npm run lint" }), step({ name: "build", uses: "gcr.io/cloud-builders/docker" })]),
  );
  assert.equal(g.nodes[0].kind, "run");
  assert.equal(g.nodes[1].kind, "uses");
  assert.equal(g.nodes[1].sub, "gcr.io/cloud-builders/docker");
});

test("github のジョブ needs があるとき、ジョブをノード・needs をエッジにすること", () => {
  const g = buildFlowGraph({
    provider: "github",
    jobs: [
      { id: "build", name: "Build & Test", runsOn: "ubuntu-latest", needs: [], steps: [] },
      { id: "deploy", name: "Deploy", runsOn: "ubuntu-latest", needs: ["build"], steps: [] },
    ],
  });
  assert.equal(g.unit, "job");
  assert.deepEqual(
    g.nodes.map((n) => n.id),
    ["build", "deploy"],
  );
  assert.equal(g.nodes[0].kind, "job");
  assert.equal(g.nodes[1].sub, "ubuntu-latest");
  assert.deepEqual(g.edges, [{ from: "build", to: "deploy" }]);
});

test("github の needs が実在しないジョブ名を指すとき、エッジを張らないこと", () => {
  const g = buildFlowGraph({
    provider: "github",
    jobs: [{ id: "deploy", name: "Deploy", runsOn: "", needs: ["nope"], steps: [] }],
  });
  assert.deepEqual(g.edges, []);
});

test("ジョブ間に依存が無い（単一ジョブ等）とき、エッジが空でフロー表示の対象外になること", () => {
  const g = buildFlowGraph({
    provider: "github",
    jobs: [{ id: "build", name: "Build", runsOn: "", needs: [], steps: [] }],
  });
  assert.equal(g.nodes.length, 1);
  assert.equal(g.edges.length, 0);
});

test("ワークフローが null のとき、空グラフを返すこと", () => {
  const g = buildFlowGraph(null);
  assert.deepEqual(g, { nodes: [], edges: [], unit: "job" });
});
