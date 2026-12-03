// Obstacle-avoiding orthogonal edge routing for diagrams with compound boxes
// (the IaC architecture view). The generic edge router in diagram.tsx only knows
// the two end nodes, so on a box-heavy diagram a line can pass behind a box or an
// unrelated node; this one searches a grid built from the placed rectangles and
// goes around everything except the boxes that contain an endpoint.

export interface RouteItem {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** id of the enclosing box, or null at the top level. */
  parent: string | null;
  box: boolean;
}

type Pt = [number, number];

const MARGIN = 10;
// Grid lines are rounded to half a pixel, so a rectangle's edge may sit this far off its line.
const SNAP = 0.5;
const BEND_COST = 24;
// A grid larger than this would make the search slow; the caller then falls back
// to its own router for every edge.
const MAX_CELLS = 400_000;

const uniqueSorted = (vs: number[]) => {
  const s = [...new Set(vs.map((v) => Math.round(v * 2) / 2))].sort((a, b) => a - b);
  return s;
};
const lowerBound = (a: number[], v: number) => {
  let lo = 0;
  let hi = a.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** Route each edge (keyed "from->to") from the side of its source facing the flow
 *  to the opposite side of its target. Edges that cannot be routed are left out. */
export function routeEdges(
  items: RouteItem[],
  edges: Array<{ from: string; to: string }>,
  direction: "RIGHT" | "DOWN",
): Map<string, Pt[]> {
  const routes = new Map<string, Pt[]>();
  const byId = new Map(items.map((it) => [it.id, it]));
  const xs = uniqueSorted(
    items.flatMap((it) => [it.x - MARGIN, it.x, it.x + it.w / 2, it.x + it.w, it.x + it.w + MARGIN]),
  );
  const ys = uniqueSorted(
    items.flatMap((it) => [it.y - MARGIN, it.y, it.y + it.h / 2, it.y + it.h, it.y + it.h + MARGIN]),
  );
  const nx = xs.length;
  const ny = ys.length;
  if (nx * ny > MAX_CELLS) return routes;

  // Cells covered by a closed leaf rectangle (borders included) can't be used.
  const leafCover = new Uint16Array(nx * ny);
  const rangeOf = (it: RouteItem) => ({
    i0: lowerBound(xs, Math.round(it.x * 2) / 2),
    i1: lowerBound(xs, Math.round((it.x + it.w) * 2) / 2),
    j0: lowerBound(ys, Math.round(it.y * 2) / 2),
    j1: lowerBound(ys, Math.round((it.y + it.h) * 2) / 2),
  });
  for (const it of items) {
    if (it.box) continue;
    const r = rangeOf(it);
    for (let j = r.j0; j <= r.j1; j++) for (let i = r.i0; i <= r.i1; i++) leafCover[j * nx + i]++;
  }
  const boxes = items.filter((it) => it.box);

  for (const e of edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const horizontal = direction === "RIGHT";
    const start: Pt = horizontal ? [a.x + a.w, a.y + a.h / 2] : [a.x + a.w / 2, a.y + a.h];
    const goal: Pt = horizontal ? [b.x, b.y + b.h / 2] : [b.x + b.w / 2, b.y];

    // Boxes that contain an endpoint are open space for this edge.
    const open = new Set<string>();
    for (const end of [a, b]) for (let p = end.parent; p; p = byId.get(p)?.parent ?? null) open.add(p);
    const closedBoxes = boxes.filter((bx) => !open.has(bx.id));

    const si = lowerBound(xs, Math.round(start[0] * 2) / 2);
    const sj = lowerBound(ys, Math.round(start[1] * 2) / 2);
    const gi = lowerBound(xs, Math.round(goal[0] * 2) / 2);
    const gj = lowerBound(ys, Math.round(goal[1] * 2) / 2);
    const blocked = (i: number, j: number) => {
      if ((i === si && j === sj) || (i === gi && j === gj)) return false;
      if (leafCover[j * nx + i] > 0) return true;
      const x = xs[i];
      const y = ys[j];
      for (const bx of closedBoxes)
        if (x >= bx.x - SNAP && x <= bx.x + bx.w + SNAP && y >= bx.y - SNAP && y <= bx.y + bx.h + SNAP) return true;
      return false;
    };

    const path = search(nx, ny, xs, ys, [si, sj], [gi, gj], blocked);
    if (path) routes.set(`${e.from}->${e.to}`, path);
  }
  return routes;
}

/** A* over grid vertices; state = (vertex, axis of the last step) so bends cost. */
function search(
  nx: number,
  ny: number,
  xs: number[],
  ys: number[],
  [si, sj]: [number, number],
  [gi, gj]: [number, number],
  blocked: (i: number, j: number) => boolean,
): Pt[] | null {
  const key = (i: number, j: number, axis: number) => (j * nx + i) * 3 + axis;
  const best = new Map<number, number>();
  const from = new Map<number, number>();
  // Binary min-heap of [f, g, key].
  const heap: Array<[number, number, number]> = [];
  const push = (item: [number, number, number]) => {
    heap.push(item);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heap[p][0] <= heap[c][0]) break;
      [heap[p], heap[c]] = [heap[c], heap[p]];
      c = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop() as [number, number, number];
    if (heap.length) {
      heap[0] = last;
      let p = 0;
      for (;;) {
        const l = 2 * p + 1;
        const r = l + 1;
        let m = p;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === p) break;
        [heap[p], heap[m]] = [heap[m], heap[p]];
        p = m;
      }
    }
    return top;
  };
  const h = (i: number, j: number) => Math.abs(xs[i] - xs[gi]) + Math.abs(ys[j] - ys[gj]);

  const k0 = key(si, sj, 2);
  best.set(k0, 0);
  push([h(si, sj), 0, k0]);
  while (heap.length) {
    const [, g, k] = pop();
    if (g > (best.get(k) ?? Infinity)) continue;
    const axis = k % 3;
    const cell = (k - axis) / 3;
    const i = cell % nx;
    const j = (cell - i) / nx;
    if (i === gi && j === gj) {
      const pts: Pt[] = [];
      for (let cur: number | undefined = k; cur !== undefined; cur = from.get(cur)) {
        const ax = cur % 3;
        const c = (cur - ax) / 3;
        const ci = c % nx;
        pts.push([xs[ci], ys[(c - ci) / nx]]);
      }
      pts.reverse();
      return pts.filter((p, n) => {
        if (n === 0 || n === pts.length - 1) return true;
        const q = pts[n - 1];
        const r = pts[n + 1];
        return !((q[0] === p[0] && p[0] === r[0]) || (q[1] === p[1] && p[1] === r[1]));
      });
    }
    for (const [di, dj] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || blocked(ni, nj)) continue;
      const nAxis = di !== 0 ? 0 : 1;
      const step = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]);
      const ng = g + step + (axis !== 2 && axis !== nAxis ? BEND_COST : 0);
      const nk = key(ni, nj, nAxis);
      if (ng < (best.get(nk) ?? Infinity)) {
        best.set(nk, ng);
        from.set(nk, k);
        push([ng + h(ni, nj), ng, nk]);
      }
    }
  }
  return null;
}
