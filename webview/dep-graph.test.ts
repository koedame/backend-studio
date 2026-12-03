import { test } from "node:test";
import assert from "node:assert/strict";
import { markVulnPaths, edgeKey, type GraphNode, type GraphEdge } from "./dep-graph.ts";

// Spec: which nodes/edges to emphasize so a vulnerable dependency's path stands out.

const node = (id: string, vulns = 0): GraphNode => ({ id, version: "1.0.0", vulns, internal: false });

test("脆弱性が無いとき、強調集合は空でグラフ全体を通常表示にすること", () => {
  const nodes = [node("a"), node("b")];
  const edges: GraphEdge[] = [{ from: "a", to: "b" }];
  const r = markVulnPaths(nodes, edges);
  assert.equal(r.nodes.size, 0);
  assert.equal(r.edges.size, 0);
});

test("深い脆弱性へのルート上のノードとエッジだけを強調すること", () => {
  // root → a → vuln, root → b (clean branch)
  const nodes = [node("root"), node("a"), node("vuln", 2), node("b")];
  const edges: GraphEdge[] = [
    { from: "root", to: "a" },
    { from: "a", to: "vuln" },
    { from: "root", to: "b" },
  ];
  const r = markVulnPaths(nodes, edges);
  assert.deepEqual([...r.nodes].sort(), ["a", "root", "vuln"]);
  // The clean branch root→b is not highlighted.
  assert.ok(r.edges.has(edgeKey({ from: "root", to: "a" })));
  assert.ok(r.edges.has(edgeKey({ from: "a", to: "vuln" })));
  assert.ok(!r.edges.has(edgeKey({ from: "root", to: "b" })));
});

test("共有された依存が脆弱なとき、両方の親が経路として強調されること", () => {
  // root → a → shared(vuln), root → b → shared(vuln)
  const nodes = [node("root"), node("a"), node("b"), node("shared", 1)];
  const edges: GraphEdge[] = [
    { from: "root", to: "a" },
    { from: "root", to: "b" },
    { from: "a", to: "shared" },
    { from: "b", to: "shared" },
  ];
  const r = markVulnPaths(nodes, edges);
  assert.deepEqual([...r.nodes].sort(), ["a", "b", "root", "shared"]);
  assert.equal(r.edges.size, 4);
});

test("循環があっても脆弱性経路の判定が無限ループしないこと", () => {
  const nodes = [node("a"), node("b", 1)];
  const edges: GraphEdge[] = [
    { from: "a", to: "b" },
    { from: "b", to: "a" },
  ];
  const r = markVulnPaths(nodes, edges);
  assert.deepEqual([...r.nodes].sort(), ["a", "b"]);
});
