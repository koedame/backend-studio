import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeGraphEdges } from "./erd-graph.ts";

// Spec: dedupeGraphEdges prepares a relation list for layered placement — it drops
// edges that would crash or clutter the layout and collapses duplicates, while
// the caller's router still draws every original relation.

const ids = (...xs: string[]) => new Set(xs);

test("通常のエッジのとき、from/to だけの配置用エッジに変換すること", () => {
  const out = dedupeGraphEdges(ids("a", "b"), [{ from: "a", to: "b", label: "FK" } as { from: string; to: string }]);
  assert.deepEqual(out, [{ from: "a", to: "b" }]);
});

test("from と to が同じ自己ループのとき、配置用エッジから除外すること", () => {
  assert.deepEqual(dedupeGraphEdges(ids("a"), [{ from: "a", to: "a" }]), []);
});

test("存在しないノードを指すエッジのとき、配置から除外すること（宙吊りエッジで落ちない）", () => {
  const out = dedupeGraphEdges(ids("a"), [
    { from: "a", to: "ghost" },
    { from: "ghost", to: "a" },
  ]);
  assert.deepEqual(out, []);
});

test("同じ from→to の並行エッジが複数あるとき、配置用エッジは1本に畳むこと", () => {
  const out = dedupeGraphEdges(ids("a", "b"), [
    { from: "a", to: "b" },
    { from: "a", to: "b" },
  ]);
  assert.equal(out.length, 1);
});

test("逆向きのエッジは別物として両方残すこと（a→b と b→a は畳まない）", () => {
  const out = dedupeGraphEdges(ids("a", "b"), [
    { from: "a", to: "b" },
    { from: "b", to: "a" },
  ]);
  assert.equal(out.length, 2);
});
