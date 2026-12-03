import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSubtree } from "./deptree.ts";

// Spec: bounded transitive BFS for the dependency graph.

const map = {
  express: { version: "4.19.2", deps: ["accepts", "qs"] },
  accepts: { version: "1.3.8", deps: ["mime-types"] },
  qs: { version: "6.11.0", deps: [] },
  "mime-types": { version: "2.1.35", deps: ["mime-db"] },
  "mime-db": { version: "1.52.0", deps: [] },
};

test("ルートから推移的に辿り、各パッケージを1ノードずつ・全エッジを返すこと", () => {
  const { nodes, edges, truncated } = buildSubtree(map, "express", 100);
  assert.deepEqual(nodes.map((n) => n.id).sort(), ["accepts", "express", "mime-db", "mime-types", "qs"]);
  assert.equal(nodes.find((n) => n.id === "express")?.version, "4.19.2");
  assert.equal(truncated, false);
  assert.deepEqual(edges.map((e) => `${e.from}->${e.to}`).sort(), [
    "accepts->mime-types",
    "express->accepts",
    "express->qs",
    "mime-types->mime-db",
  ]);
});

test("ノード上限に達したら truncated を立て、上限超のノードと宙吊りエッジを含めないこと", () => {
  const { nodes, edges, truncated } = buildSubtree(map, "express", 3);
  assert.equal(nodes.length, 3); // express + accepts + qs (BFS order), mime-* dropped
  assert.equal(truncated, true);
  // mime-types was excluded, so accepts->mime-types must not appear.
  assert.ok(!edges.some((e) => e.to === "mime-types"));
  for (const e of edges) {
    assert.ok(nodes.some((n) => n.id === e.from));
    assert.ok(nodes.some((n) => n.id === e.to));
  }
});

test("循環依存（A→B→A）でも各ノード1回・無限ループしないこと", () => {
  const cyclic = { a: { version: "1", deps: ["b"] }, b: { version: "1", deps: ["a"] } };
  const { nodes, edges } = buildSubtree(cyclic, "a", 100);
  assert.deepEqual(nodes.map((n) => n.id).sort(), ["a", "b"]);
  assert.deepEqual(edges.map((e) => `${e.from}->${e.to}`).sort(), ["a->b", "b->a"]);
});

test("depsMap に無いパッケージは version 不明の葉ノードとして残すこと", () => {
  const { nodes } = buildSubtree({ root: { version: "1.0.0", deps: ["ghost"] } }, "root", 100);
  const ghost = nodes.find((n) => n.id === "ghost");
  assert.equal(ghost?.version, "");
});

test("依存を持たないルート（go.mod 等）は単一ノード・エッジ無しになること", () => {
  const { nodes, edges, truncated } = buildSubtree({ solo: { version: "1.0.0", deps: [] } }, "solo", 100);
  assert.deepEqual(nodes, [{ id: "solo", version: "1.0.0" }]);
  assert.deepEqual(edges, []);
  assert.equal(truncated, false);
});
