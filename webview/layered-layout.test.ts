import { test } from "node:test";
import assert from "node:assert/strict";
import { layeredLayout, type LayeredOptions } from "./layered-layout.ts";

// Spec: layeredLayout places nodes in layers along the flow direction so that edges
// run forward, keeps neighbours apart, orders each layer to avoid crossings, and
// gives the same answer for the same input.

const RIGHT: LayeredOptions = { direction: "RIGHT", layerGap: 100, nodeGap: 20, componentGap: 50 };
const DOWN: LayeredOptions = { ...RIGHT, direction: "DOWN" };

const box = (id: string, w = 100, h = 40) => ({ id, w, h });
const at = (r: ReturnType<typeof layeredLayout>, id: string) => r.pos.get(id) as { x: number; y: number };

test("ノードが無いとき、空の配置を返すこと", () => {
  const r = layeredLayout([], [], RIGHT);
  assert.equal(r.pos.size, 0);
  assert.equal(r.width, 0);
  assert.equal(r.height, 0);
});

test("一本鎖で RIGHT のとき、辺の向きに層が進み層の間隔が空くこと", () => {
  const r = layeredLayout(
    [box("a"), box("b"), box("c")],
    [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
    RIGHT,
  );
  assert.equal(at(r, "a").x, 0);
  assert.equal(at(r, "b").x, 100 + 100);
  assert.equal(at(r, "c").x, 2 * (100 + 100));
  assert.equal(r.width, 3 * 100 + 2 * 100);
});

test("一本鎖で DOWN のとき、辺の向きに下へ進み、層の厚みは高さで決まること", () => {
  const r = layeredLayout([box("a"), box("b")], [{ from: "a", to: "b" }], DOWN);
  assert.equal(at(r, "a").y, 0);
  assert.equal(at(r, "b").y, 40 + 100);
  assert.equal(r.height, 2 * 40 + 100);
});

test("同じ層に複数のノードが並ぶとき、nodeGap 未満では近づかないこと", () => {
  const r = layeredLayout(
    [box("root"), box("x"), box("y"), box("z")],
    [
      { from: "root", to: "x" },
      { from: "root", to: "y" },
      { from: "root", to: "z" },
    ],
    RIGHT,
  );
  const ys = ["x", "y", "z"].map((id) => at(r, id).y).sort((a, b) => a - b);
  assert.ok(ys[1] - ys[0] >= 40 + 20);
  assert.ok(ys[2] - ys[1] >= 40 + 20);
});

test("辺が自己ループや存在しないノード宛てのとき、無視して配置できること", () => {
  const r = layeredLayout(
    [box("a"), box("b")],
    [
      { from: "a", to: "a" },
      { from: "a", to: "ghost" },
      { from: "a", to: "b" },
    ],
    RIGHT,
  );
  assert.equal(r.pos.size, 2);
  assert.ok(at(r, "b").x > at(r, "a").x);
});

test("辺が循環しているとき、落ちずに全ノードを配置し、循環のどこかだけが逆向きになること", () => {
  const edges = [
    { from: "a", to: "b" },
    { from: "b", to: "c" },
    { from: "c", to: "a" },
  ];
  const r = layeredLayout([box("a"), box("b"), box("c")], edges, RIGHT);
  assert.equal(r.pos.size, 3);
  const backward = edges.filter((e) => at(r, e.to).x <= at(r, e.from).x).length;
  assert.equal(backward, 1);
});

test("辺でつながらないノードのとき、重ならず componentGap 以上離れること", () => {
  const nodes = ["a", "b", "c", "d"].map((id) => box(id, 100, 100));
  const r = layeredLayout(nodes, [], RIGHT);
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const p = at(r, nodes[i].id);
      const q = at(r, nodes[j].id);
      const apartX = Math.max(p.x - (q.x + 100), q.x - (p.x + 100));
      const apartY = Math.max(p.y - (q.y + 100), q.y - (p.y + 100));
      assert.ok(Math.max(apartX, apartY) >= 50, `${nodes[i].id} と ${nodes[j].id} が近すぎる`);
    }
  }
});

test("参照元だけのノードのとき、層 0 に置き去りにせず参照先の隣の層へ寄せること", () => {
  // a→b→c→d is the long chain; e only feeds d, so it belongs next to d, not beside a.
  const r = layeredLayout(
    [box("a"), box("b"), box("c"), box("d"), box("e")],
    [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "d" },
      { from: "e", to: "d" },
    ],
    RIGHT,
  );
  assert.equal(at(r, "e").x, at(r, "c").x);
});

test("入力順のままだと辺が交差する二部グラフのとき、並べ替えて交差をなくすこと", () => {
  const left = ["l0", "l1", "l2", "l3"];
  const right = ["r0", "r1", "r2", "r3"];
  const edges = left.map((l, i) => ({ from: l, to: right[3 - i] }));
  const r = layeredLayout(
    [...left, ...right].map((id) => box(id)),
    edges,
    RIGHT,
  );
  const order = (ids: string[]) => [...ids].sort((p, q) => at(r, p).y - at(r, q).y);
  const rightOrder = order(right);
  const leftOrder = order(left);
  // Edges l_i → r_(3-i) must not cross: the left order and the right order they point at agree.
  const targets = leftOrder.map((l) => right[3 - left.indexOf(l)]);
  assert.deepEqual(targets, rightOrder);
});

test("同じ入力を繰り返したとき、毎回同じ配置になること（再現性）", () => {
  const nodes = Array.from({ length: 30 }, (_, i) => box(`n${i}`, 80 + (i % 5) * 20, 40 + (i % 3) * 30));
  const edges = Array.from({ length: 45 }, (_, i) => ({ from: `n${(i * 7) % 30}`, to: `n${(i * 11 + 3) % 30}` }));
  const a = layeredLayout(nodes, edges, DOWN);
  const b = layeredLayout(nodes, edges, DOWN);
  assert.deepEqual([...a.pos], [...b.pos]);
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
});

test("層をまたぐ長い辺があるとき、その辺が途中の層のノードを避けて並べ替えられること", () => {
  // a→d skips b and c; the chain a→b→c→d must stay on one line and the long edge goes beside it.
  const r = layeredLayout(
    [box("a"), box("b"), box("c"), box("d")],
    [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "d" },
      { from: "a", to: "d" },
    ],
    RIGHT,
  );
  for (const [p, q] of [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ]) {
    assert.ok(Math.abs(at(r, p).y - at(r, q).y) < 1, `${p} と ${q} が一直線に並ばない`);
  }
});
