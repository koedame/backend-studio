import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ARCH_OPTIONS,
  DEP_GRAPH_OPTIONS,
  INFRA_OPTIONS,
  PLATFORM_GRAPH_OPTIONS,
  layoutErd,
  layoutGraph,
  layoutHierarchy,
  layoutNested,
  type HierNode,
  type LayoutEdge,
  type LayoutNode,
  type LayoutOptions,
} from "./erd-layout.ts";

// Spec: the screens place nodes with erd-layout.ts. These tests hold that layout to
// the standard of the engine it replaced. fixtures/elk-layouts.json holds inputs
// (the five screens' sample data plus seeded random graphs) together with the node
// positions elkjs 0.11.1's `layered` algorithm gave for the same options; the
// layouts here must be no more tangled than those, not much bigger, and never
// overlap.

interface Fixture {
  name: string;
  opt: "erd" | "dep" | "platform" | "infra" | "arch";
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  elk: { width: number; height: number; pos: Record<string, number[]> };
}
interface HierFixture {
  name: string;
  opt: "infra" | "arch";
  roots: HierNode[];
  edges: LayoutEdge[];
  elk: { width: number; height: number };
}
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/elk-layouts.json", import.meta.url), "utf8")) as {
  graphs: Fixture[];
  hierarchies: HierFixture[];
};

const OPTIONS: Record<string, LayoutOptions> = {
  dep: DEP_GRAPH_OPTIONS,
  platform: PLATFORM_GRAPH_OPTIONS,
  infra: INFRA_OPTIONS,
  arch: ARCH_OPTIONS,
};

type Rect = { x: number; y: number; w: number; h: number };

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Edges leave the side facing the flow and enter the opposite side; two edges
 *  cross when those segments properly intersect. A straight segment only
 *  approximates an edge that skips layers (the real one takes a track through the
 *  layers in between), so this is a rough measure, compared with a tolerance. */
function crossings(edges: LayoutEdge[], rect: (id: string) => Rect, horizontal: boolean) {
  const side = (p: number[], q: number[], r: number[]) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const ends = edges.map((e) => {
    const a = rect(e.from);
    const b = rect(e.to);
    return horizontal
      ? [
          [a.x + a.w, a.y + a.h / 2],
          [b.x, b.y + b.h / 2],
        ]
      : [
          [a.x + a.w / 2, a.y + a.h],
          [b.x + b.w / 2, b.y],
        ];
  });
  let n = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const e = edges[i];
      const f = edges[j];
      if (e.from === f.from || e.from === f.to || e.to === f.from || e.to === f.to) continue;
      const [[a, b], [c, d]] = [ends[i], ends[j]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) n++;
    }
  }
  return n;
}

const run = (f: Fixture) =>
  f.opt === "erd" ? layoutErd(f.nodes, f.edges) : layoutGraph(f.nodes, f.edges, OPTIONS[f.opt]);

for (const f of fixtures.graphs) {
  const dim = new Map(f.nodes.map((n) => [n.id, n]));
  const elkRect = (id: string): Rect => {
    const [x, y] = f.elk.pos[id];
    return { x, y, w: (dim.get(id) as LayoutNode).w, h: (dim.get(id) as LayoutNode).h };
  };
  const horizontal = f.opt === "erd" || f.opt === "platform";

  test(`${f.name}: ノードが互いに重ならないこと`, async () => {
    const r = await run(f);
    const ps = [...r.placed.values()];
    assert.equal(ps.length, f.nodes.length);
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) assert.ok(!overlaps(ps[i], ps[j]), `${ps[i].id} と ${ps[j].id} が重なる`);
    }
    for (const p of ps) assert.ok(p.x + p.w <= r.width && p.y + p.h <= r.height, `${p.id} が描画範囲の外`);
  });

  test(`${f.name}: 辺の交差が ELK の layered と同等以下であること`, async () => {
    const r = await run(f);
    const mine = crossings(f.edges, (id) => r.placed.get(id) as Rect, horizontal);
    const elk = crossings(f.edges, elkRect, horizontal);
    assert.ok(mine <= elk + Math.max(6, Math.ceil(elk * 0.5)), `交差 ${mine} 本（ELK は ${elk} 本）`);
  });

  test(`${f.name}: 逆向きの辺が ELK より増えず、全体の大きさが ELK の 1.6 倍に収まること`, async () => {
    const r = await run(f);
    const backward = (rect: (id: string) => Rect) =>
      f.edges.filter((e) => (horizontal ? rect(e.to).x <= rect(e.from).x : rect(e.to).y <= rect(e.from).y)).length;
    assert.ok(backward((id) => r.placed.get(id) as Rect) <= backward(elkRect));
    assert.ok(r.width * r.height <= f.elk.width * f.elk.height * 1.6, `${Math.round(r.width)}x${Math.round(r.height)}`);
  });

  test(`${f.name}: 同じ入力を2回配置したとき、同じ位置になること（再現性）`, async () => {
    const a = await run(f);
    const b = await run(f);
    assert.deepEqual([...a.placed], [...b.placed]);
  });
}

test("エッジが重複・自己ループ・未知ノード宛てのとき、全ノードを配置して落ちないこと", async () => {
  const r = await layoutErd(
    [
      { id: "a", w: 100, h: 50 },
      { id: "b", w: 100, h: 50 },
    ],
    [
      { from: "a", to: "b" },
      { from: "a", to: "b" },
      { from: "a", to: "a" },
      { from: "b", to: "ghost" },
    ],
  );
  assert.equal(r.placed.size, 2);
  assert.ok((r.placed.get("b") as Rect).x > (r.placed.get("a") as Rect).x);
});

test("ノードが無いとき、空の配置を返すこと", async () => {
  const r = await layoutErd([], []);
  assert.equal(r.placed.size, 0);
  assert.equal(r.width + r.height, 0);
});

test("ERD で FK 元から参照先へ辺があるとき、FK 元が左・参照先が右に並ぶこと", async () => {
  const r = await layoutErd(
    [
      { id: "orders", w: 200, h: 100 },
      { id: "users", w: 200, h: 100 },
    ],
    [{ from: "orders", to: "users" }],
  );
  assert.ok((r.placed.get("orders") as Rect).x + 200 < (r.placed.get("users") as Rect).x);
});

test("依存グラフのとき、依存元が上・依存先が下に並ぶこと", async () => {
  const r = await layoutGraph(
    [
      { id: "app", w: 100, h: 40 },
      { id: "lib", w: 100, h: 40 },
    ],
    [{ from: "app", to: "lib" }],
    DEP_GRAPH_OPTIONS,
  );
  assert.ok((r.placed.get("app") as Rect).y + 40 < (r.placed.get("lib") as Rect).y);
});

for (const h of fixtures.hierarchies) {
  const collect = (nodes: HierNode[], out: HierNode[] = []) => {
    for (const n of nodes) {
      out.push(n);
      collect(n.children ?? [], out);
    }
    return out;
  };

  test(`${h.name}(${h.opt}): 子は箱の余白の内側に収まり、兄弟どうしは重ならないこと`, async () => {
    const opts = OPTIONS[h.opt];
    const r = await layoutHierarchy(h.roots, h.edges, opts);
    const rect = (id: string) => (r.boxes.get(id) ?? r.nodes.get(id)) as Rect;
    const walk = (siblings: HierNode[], inner: Rect | null) => {
      for (const n of siblings) {
        const p = rect(n.id);
        assert.ok(p, `${n.id} が配置されていない`);
        if (inner) {
          assert.ok(
            p.x >= inner.x && p.y >= inner.y && p.x + p.w <= inner.x + inner.w && p.y + p.h <= inner.y + inner.h,
            `${n.id} が親の内側に無い`,
          );
        }
        if (n.children?.length) {
          const pad = opts.padding;
          walk(n.children, {
            x: p.x + pad.left,
            y: p.y + pad.top,
            w: p.w - pad.left - pad.right,
            h: p.h - pad.top - pad.bottom,
          });
        }
      }
      for (let i = 0; i < siblings.length; i++) {
        for (let j = i + 1; j < siblings.length; j++) {
          assert.ok(
            !overlaps(rect(siblings[i].id), rect(siblings[j].id)),
            `${siblings[i].id} と ${siblings[j].id} が重なる`,
          );
        }
      }
    };
    walk(h.roots, null);
    assert.equal(r.boxes.size + r.nodes.size, collect(h.roots).length);
  });

  test(`${h.name}(${h.opt}): 全体の大きさが ELK の 1.6 倍に収まり、同じ入力で同じ位置になること`, async () => {
    const a = await layoutHierarchy(h.roots, h.edges, OPTIONS[h.opt]);
    const b = await layoutHierarchy(h.roots, h.edges, OPTIONS[h.opt]);
    assert.ok(a.width * a.height <= h.elk.width * h.elk.height * 1.6, `${Math.round(a.width)}x${Math.round(a.height)}`);
    assert.deepEqual([...a.nodes], [...b.nodes]);
    assert.deepEqual([...a.boxes], [...b.boxes]);
  });
}

test("構成図のオプションのとき、辺の経路が無関係なノードの上を通らず、端のノードから出入りすること", async () => {
  const h = fixtures.hierarchies.find((x) => x.opt === "arch") as HierFixture;
  const r = await layoutHierarchy(h.roots, h.edges, ARCH_OPTIONS);
  assert.ok(r.routes.size > 0);
  for (const [key, pts] of r.routes) {
    const [from, to] = key.split("->");
    const a = (r.nodes.get(from) ?? r.boxes.get(from)) as Rect;
    const b = (r.nodes.get(to) ?? r.boxes.get(to)) as Rect;
    const near = (p: number[], x: number, y: number) => Math.abs(p[0] - x) <= 0.5 && Math.abs(p[1] - y) <= 0.5;
    assert.ok(near(pts[0], a.x + a.w / 2, a.y + a.h), `${key} が始点から出ていない`);
    assert.ok(near(pts[pts.length - 1], b.x + b.w / 2, b.y), `${key} が終点に入っていない`);
    for (const other of r.nodes.values()) {
      if (other.id === from || other.id === to) continue;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[i + 1];
        const seg = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
        assert.ok(!overlaps({ ...seg, w: seg.w || 0.01, h: seg.h || 0.01 }, other), `${key} が ${other.id} を貫く`);
      }
    }
  }
});

test("ルートを求めないオプションのとき、辺の経路を返さないこと", async () => {
  const h = fixtures.hierarchies.find((x) => x.opt === "infra") as HierFixture;
  const r = await layoutHierarchy(h.roots, h.edges, INFRA_OPTIONS);
  assert.equal(r.routes.size, 0);
});

test("空の箱を宣言したとき、指定した大きさのまま箱として返すこと", async () => {
  const r = await layoutHierarchy([{ id: "subnet", w: 190, h: 64, children: [] }], [], ARCH_OPTIONS);
  const box = r.boxes.get("subnet") as Rect;
  assert.equal(box.w, 190);
  assert.equal(box.h, 64);
  assert.equal(r.nodes.size, 0);
});

test("箱をまたぐ辺があるとき、双方の箱の祖先を並べて参照元の箱を参照先の箱より先の層に置くこと", async () => {
  const r = await layoutNested(
    [
      { id: "front", children: [{ id: "web", w: 100, h: 50 }] },
      { id: "back", children: [{ id: "db", w: 100, h: 50 }] },
    ],
    [{ id: "disk", w: 80, h: 40 }],
    [
      { from: "web", to: "db" },
      { from: "db", to: "disk" },
    ],
    INFRA_OPTIONS,
  );
  const front = r.groups.get("front") as Rect;
  const back = r.groups.get("back") as Rect;
  assert.ok(front.x + front.w < back.x);
  assert.ok(back.x + back.w < (r.loose.get("disk") as Rect).x);
  assert.deepEqual([...r.nodes.keys()].sort(), ["db", "web"]);
  const web = r.nodes.get("web") as Rect;
  assert.ok(web.x >= front.x + INFRA_OPTIONS.padding.left && web.y >= front.y + INFRA_OPTIONS.padding.top);
});
