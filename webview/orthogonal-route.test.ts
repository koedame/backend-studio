import { test } from "node:test";
import assert from "node:assert/strict";
import { routeEdges, type RouteItem } from "./orthogonal-route.ts";

// Spec: routeEdges draws orthogonal polylines from the side of the source facing the
// flow to the opposite side of the target, going around every node and every box
// except the boxes that contain an endpoint.

const leaf = (id: string, x: number, y: number, parent: string | null = null, w = 100, h = 40): RouteItem => ({
  id,
  x,
  y,
  w,
  h,
  parent,
  box: false,
});
const box = (id: string, x: number, y: number, w: number, h: number, parent: string | null = null): RouteItem => ({
  id,
  x,
  y,
  w,
  h,
  parent,
  box: true,
});

type Pt = [number, number];
const route = (items: RouteItem[], from: string, to: string, direction: "RIGHT" | "DOWN" = "DOWN") =>
  routeEdges(items, [{ from, to }], direction).get(`${from}->${to}`) as Pt[];

/** True when a segment passes through the rectangle or touches its border. */
const touches = (a: Pt, b: Pt, r: { x: number; y: number; w: number; h: number }) =>
  Math.max(a[0], b[0]) >= r.x &&
  Math.min(a[0], b[0]) <= r.x + r.w &&
  Math.max(a[1], b[1]) >= r.y &&
  Math.min(a[1], b[1]) <= r.y + r.h;

const hits = (pts: Pt[], r: { x: number; y: number; w: number; h: number }) =>
  pts.slice(1).some((p, i) => touches(pts[i], p, r));

test("真下にあるノードへの辺のとき、始点の下辺中央から終点の上辺中央まで一直線に結ぶこと", () => {
  const pts = route([leaf("a", 0, 0), leaf("b", 0, 140)], "a", "b");
  assert.deepEqual(pts, [
    [50, 40],
    [50, 140],
  ]);
});

test("RIGHT のとき、始点の右辺中央から終点の左辺中央へ結ぶこと", () => {
  const pts = route([leaf("a", 0, 0), leaf("b", 200, 0)], "a", "b", "RIGHT");
  assert.deepEqual(pts, [
    [100, 20],
    [200, 20],
  ]);
});

test("間に別のノードがあるとき、そのノードを避けて迂回し、折れ線は直角だけで出来ていること", () => {
  const blocker = leaf("blocker", 0, 70);
  const pts = route([leaf("a", 0, 0), blocker, leaf("b", 0, 140)], "a", "b");
  assert.ok(pts.length > 2);
  assert.ok(!hits(pts, blocker));
  for (let i = 1; i < pts.length; i++)
    assert.ok(pts[i][0] === pts[i - 1][0] || pts[i][1] === pts[i - 1][1], "斜めの線がある");
  assert.deepEqual(pts[0], [50, 40]);
  assert.deepEqual(pts[pts.length - 1], [50, 140]);
});

test("関係の無い箱が間にあるとき、箱の中を通らずに避けること", () => {
  const wall = box("wall", -200, 60, 450, 40);
  const pts = route([leaf("a", 0, 0), leaf("b", 0, 140), wall], "a", "b");
  assert.ok(!hits(pts, wall));
});

test("始点と終点を囲む箱の中のとき、その箱の壁は障害物にならず内側を通れること", () => {
  const items = [box("outer", -20, -20, 160, 220), leaf("a", 0, 0, "outer"), leaf("b", 0, 140, "outer")];
  const pts = route(items, "a", "b");
  assert.deepEqual(pts, [
    [50, 40],
    [50, 140],
  ]);
});

test("箱どうしをつなぐとき、箱の下辺から別の箱の上辺へ結ぶこと", () => {
  const items = [box("top", 0, 0, 200, 100), box("bottom", 0, 200, 200, 100)];
  assert.deepEqual(route(items, "top", "bottom"), [
    [100, 100],
    [100, 200],
  ]);
});

test("存在しないノードを指す辺のとき、その辺の経路を返さないこと", () => {
  const routes = routeEdges([leaf("a", 0, 0)], [{ from: "a", to: "ghost" }], "DOWN");
  assert.equal(routes.size, 0);
});
