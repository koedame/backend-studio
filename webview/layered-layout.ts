// Layered (Sugiyama-style) graph placement, pure and dependency-free: the engine
// behind every node-and-edge screen (ERD, dependency graph, CI/CD and Platform
// topology, Infra, IaC architecture). It only positions nodes — edges are drawn by
// the callers' own routers.
//
// Pipeline per connected component: break cycles (reverse DFS back edges) → assign
// layers by longest path, then pull each node toward the side with more edges →
// reduce crossings with barycenter sweeps + adjacent swaps over a graph where long
// edges are split by dummy nodes → assign coordinates across the layers by
// order-preserving least-squares placement. Components are then shelf-packed.
// Ties always fall back to input order, so the same input gives the same output.

export interface LNode {
  id: string;
  w: number;
  h: number;
}
export interface LEdge {
  from: string;
  to: string;
}
export interface LayeredOptions {
  /** RIGHT: layers are columns, edges run left→right. DOWN: layers are rows. */
  direction: "RIGHT" | "DOWN";
  /** Space between consecutive layers. */
  layerGap: number;
  /** Space between neighbours inside a layer. */
  nodeGap: number;
  /** Space between disconnected components. */
  componentGap: number;
}
export interface LayeredResult {
  pos: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

// Extra shuffled starts per component: more for small graphs, where they are cheap
// and each start can find a clearly better order; fewer as the graph grows.
const MIN_RANDOM_STARTS = 2;
const MAX_RANDOM_STARTS = 40;
const START_BUDGET = 3000;
const SWEEPS = 40;
const STALE_SWEEPS = 6;
const PLACE_ROUNDS = 12;
// Gap kept between a long edge's dummy track and its neighbours.
const TRACK_GAP = 12;
// Disconnected components are packed toward this width:height ratio. A top-down
// drawing already grows tall with its layers, so its loose parts sit side by side
// (wide ratio); a left-to-right drawing grows wide, so they stack.
const ASPECT = { RIGHT: 1.6, DOWN: 6 };

export function layeredLayout(nodes: LNode[], edges: LEdge[], opts: LayeredOptions): LayeredResult {
  const n = nodes.length;
  if (n === 0) return { pos: new Map(), width: 0, height: 0 };
  const index = new Map(nodes.map((nd, i) => [nd.id, i]));
  const out: number[][] = nodes.map(() => []);
  const seen = new Set<string>();
  for (const e of edges) {
    const u = index.get(e.from);
    const v = index.get(e.to);
    if (u === undefined || v === undefined || u === v || seen.has(`${u}>${v}`)) continue;
    seen.add(`${u}>${v}`);
    out[u].push(v);
  }

  // Connected components (undirected), each listed in input order.
  const parent = nodes.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  out.forEach((vs, u) => {
    for (const v of vs) parent[find(u)] = find(v);
  });
  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = byRoot.get(r);
    if (list) list.push(i);
    else byRoot.set(r, [i]);
  }

  const parts = [...byRoot.values()].map((members) => {
    const local = layoutComponent(members, nodes, out, opts);
    let w = 0;
    let h = 0;
    for (const [i, p] of local) {
      w = Math.max(w, p.x + nodes[i].w);
      h = Math.max(h, p.y + nodes[i].h);
    }
    return { local, w, h };
  });

  const packed = packShelves(parts, opts.componentGap, ASPECT[opts.direction]);
  const pos = new Map<string, { x: number; y: number }>();
  parts.forEach((part, k) => {
    const at = packed.at[k];
    for (const [i, p] of part.local) pos.set(nodes[i].id, { x: p.x + at.x, y: p.y + at.y });
  });
  return { pos, width: packed.width, height: packed.height };
}

/** Largest components first, filled into rows no wider than the target ratio asks
 *  for — so a handful of unrelated tables become a compact block, not a column. */
function packShelves(parts: Array<{ w: number; h: number }>, gap: number, aspect: number) {
  const order = parts.map((_, k) => k).sort((a, b) => parts[b].w * parts[b].h - parts[a].w * parts[a].h || a - b);
  const area = parts.reduce((s, p) => s + (p.w + gap) * (p.h + gap), 0);
  const limit = Math.max(...parts.map((p) => p.w), Math.sqrt(area * aspect));
  const at: Array<{ x: number; y: number }> = parts.map(() => ({ x: 0, y: 0 }));
  let x = 0;
  let y = 0;
  let rowH = 0;
  let width = 0;
  for (const k of order) {
    const p = parts[k];
    if (x > 0 && x + p.w > limit) {
      x = 0;
      y += rowH + gap;
      rowH = 0;
    }
    at[k] = { x, y };
    x += p.w + gap;
    rowH = Math.max(rowH, p.h);
    width = Math.max(width, at[k].x + p.w);
  }
  return { at, width, height: y + rowH };
}

interface Vtx {
  real: boolean;
  /** Index into the caller's node list (real vertices only). */
  node: number;
  /** Extent along the flow (a) and across it (b). */
  a: number;
  b: number;
  layer: number;
}

function layoutComponent(
  members: number[],
  nodes: LNode[],
  outAll: number[][],
  opts: LayeredOptions,
): Map<number, { x: number; y: number }> {
  const horizontal = opts.direction === "RIGHT";
  const m = members.length;
  const slot = new Map(members.map((g, l) => [g, l]));

  // ── 1. Cycle removal: a DFS back edge is reversed, so the rest points one way.
  const succ: number[][] = members.map(() => []);
  const hasIn = members.map(() => false);
  for (const g of members) {
    for (const t of outAll[g]) hasIn[slot.get(t) as number] = true;
  }
  const state = members.map(() => 0); // 0 new, 1 on the stack, 2 done
  const arcs = new Set<string>();
  const addArc = (u: number, v: number) => {
    if (arcs.has(`${u}>${v}`)) return;
    arcs.add(`${u}>${v}`);
    succ[u].push(v);
  };
  const roots = [...members.keys()].sort((a, b) => Number(hasIn[a]) - Number(hasIn[b]) || a - b);
  for (const r of roots) {
    if (state[r]) continue;
    const stack: Array<{ v: number; k: number }> = [{ v: r, k: 0 }];
    state[r] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const targets = outAll[members[top.v]];
      if (top.k < targets.length) {
        const t = slot.get(targets[top.k++]) as number;
        if (state[t] === 1) addArc(t, top.v);
        else {
          addArc(top.v, t);
          if (state[t] === 0) {
            state[t] = 1;
            stack.push({ v: t, k: 0 });
          }
        }
      } else {
        state[top.v] = 2;
        stack.pop();
      }
    }
  }
  const pred: number[][] = members.map(() => []);
  succ.forEach((vs, u) => {
    for (const v of vs) pred[v].push(u);
  });

  // ── 2. Layers: longest path from the sources, then shorten edges (a source goes
  // next to its consumers, not to layer 0).
  const layer = members.map(() => 0);
  const indeg = pred.map((p) => p.length);
  const queue = [...members.keys()].filter((v) => indeg[v] === 0);
  const topo: number[] = [];
  for (let qi = 0; qi < queue.length; qi++) {
    const u = queue[qi];
    topo.push(u);
    for (const v of succ[u]) {
      layer[v] = Math.max(layer[v], layer[u] + 1);
      if (--indeg[v] === 0) queue.push(v);
    }
  }
  // Moving a node one layer changes the total edge length by (in-edges − out-edges),
  // so it settles at the earliest/latest layer its neighbours allow.
  for (let pass = 0; pass < 20; pass++) {
    let moved = false;
    for (const v of pass % 2 ? [...topo].reverse() : topo) {
      const surplus = pred[v].length - succ[v].length;
      if (surplus === 0) continue;
      const to =
        surplus > 0
          ? pred[v].length
            ? Math.max(...pred[v].map((p) => layer[p])) + 1
            : layer[v]
          : succ[v].length
            ? Math.min(...succ[v].map((s) => layer[s])) - 1
            : layer[v];
      if (to !== layer[v]) {
        layer[v] = to;
        moved = true;
      }
    }
    if (!moved) break;
  }
  const minLayer = Math.min(...layer);
  for (let v = 0; v < m; v++) layer[v] -= minLayer;

  // ── 3. Layered graph: real vertices first, then one dummy per layer a long edge crosses.
  const vtx: Vtx[] = members.map((g, v) => ({
    real: true,
    node: g,
    a: horizontal ? nodes[g].w : nodes[g].h,
    b: horizontal ? nodes[g].h : nodes[g].w,
    layer: layer[v],
  }));
  const down: number[][] = members.map(() => []);
  const up: number[][] = members.map(() => []);
  const link = (u: number, v: number) => {
    down[u].push(v);
    up[v].push(u);
  };
  for (let u = 0; u < m; u++) {
    for (const v of succ[u]) {
      let prev = u;
      for (let l = layer[u] + 1; l < layer[v]; l++) {
        const d = vtx.length;
        vtx.push({ real: false, node: -1, a: 0, b: 0, layer: l });
        down.push([]);
        up.push([]);
        link(prev, d);
        prev = d;
      }
      link(prev, v);
    }
  }
  const layerCount = Math.max(...layer) + 1;

  // ── 4+5. Order within layers: crossing reduction from several starting orders
  // (the heuristic is local, so the start matters); the fewest crossings wins and
  // ties keep the earliest start, which keeps the result stable.
  const where = vtx.map(() => 0);
  const reindex = (ls: number[][]) => {
    for (const vs of ls) for (let i = 0; i < vs.length; i++) where[vs[i]] = i;
  };
  const countCrossings = (ls: number[][]) => {
    reindex(ls);
    let total = 0;
    for (let l = 0; l + 1 < ls.length; l++) total += gapCrossings(ls[l], down, where);
    return total;
  };
  const depthFirst = (roots: number[], kidsOf: number[][], reverseKids: boolean) => {
    const ls: number[][] = Array.from({ length: layerCount }, () => []);
    const visited = vtx.map(() => false);
    for (const start of roots) {
      const stack = [start];
      while (stack.length) {
        const v = stack.pop() as number;
        if (visited[v]) continue;
        visited[v] = true;
        ls[vtx[v].layer].push(v);
        const kids = kidsOf[v];
        if (reverseKids) for (const k of kids) stack.push(k);
        else for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
    }
    return ls;
  };
  const real = [...Array(m).keys()];
  const sources = real.filter((v) => !up[v].length);
  const starts = [
    depthFirst([...sources, ...real], down, false),
    depthFirst([...sources, ...real], down, true),
    depthFirst(
      [...real]
        .reverse()
        .filter((v) => !up[v].length)
        .concat([...real].reverse()),
      down,
      false,
    ),
  ];
  // Seeded shuffles of the first start: a fixed seed keeps results reproducible.
  let seed = 12345;
  const nextRandom = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const randomStarts = Math.max(MIN_RANDOM_STARTS, Math.min(MAX_RANDOM_STARTS, Math.floor(START_BUDGET / vtx.length)));
  for (let k = 0; k < randomStarts; k++) {
    const shuffled = starts[0].map((vs) => [...vs]);
    for (const vs of shuffled) {
      for (let i = vs.length - 1; i > 0; i--) {
        const j = Math.floor(nextRandom() * (i + 1));
        [vs[i], vs[j]] = [vs[j], vs[i]];
      }
    }
    starts.push(shuffled);
  }
  let layers = starts[0];
  let bestScore = Infinity;
  for (const [start, median] of starts.flatMap((st) => [[st, false] as const, [st, true] as const])) {
    const cur = start.map((vs) => [...vs]);
    let runBest = start.map((vs) => [...vs]);
    let runScore = countCrossings(cur);
    let stale = 0;
    for (let sweep = 0; sweep < SWEEPS && runScore > 0 && stale < STALE_SWEEPS; sweep++) {
      if (sweep % 2 === 0) for (let l = 1; l < cur.length; l++) reorder(cur[l], up, where, median);
      else for (let l = cur.length - 2; l >= 0; l--) reorder(cur[l], down, where, median);
      transpose(cur, up, down, where);
      const score = countCrossings(cur);
      if (score < runScore) {
        runScore = score;
        runBest = cur.map((vs) => [...vs]);
        stale = 0;
      } else stale++;
    }
    if (runScore < bestScore) {
      bestScore = runScore;
      layers = runBest;
    }
  }
  reindex(layers);

  // ── 6. Coordinates across the layers (b), then along them (a).
  const cross = vtx.map(() => 0);
  const gapBetween = (u: number, v: number) =>
    vtx[u].real && vtx[v].real ? opts.nodeGap : Math.min(opts.nodeGap, TRACK_GAP);
  for (const vs of layers) {
    let at = 0;
    vs.forEach((v, i) => {
      if (i > 0) at += gapBetween(vs[i - 1], v);
      cross[v] = at;
      at += vtx[v].b;
    });
  }
  const settle = (l: number, from: number[][]) => {
    const vs = layers[l];
    const want = vs.map((v) => {
      const ns = from[v];
      if (!ns.length) return { t: cross[v], w: 0.01 };
      // Weighted mean of the neighbours' centres. A long edge's segments hold each
      // other hardest, so the edge stays straight, while its pull on the real nodes
      // at its ends is slight so a chain of real nodes stays in line beside it.
      let sum = 0;
      let wsum = 0;
      for (const u of ns) {
        const w = vtx[u].real ? 1 : vtx[v].real ? 0.02 : 4;
        sum += (cross[u] + vtx[u].b / 2) * w;
        wsum += w;
      }
      const target = sum / wsum;
      // When boxes collide, a long edge's track gives way to real nodes.
      return { t: target - vtx[v].b / 2, w: vtx[v].real ? 1 : 0.001 };
    });
    const placed = placeInOrder(
      want.map((x) => x.t),
      want.map((x) => x.w),
      vs.map((v) => vtx[v].b),
      vs.map((v, i) => (i + 1 < vs.length ? gapBetween(v, vs[i + 1]) : 0)),
    );
    let moved = false;
    vs.forEach((v, i) => {
      if (Math.abs(cross[v] - placed[i]) > 0.5) moved = true;
      cross[v] = placed[i];
    });
    return moved;
  };
  // Sweep down then up until nothing moves any more.
  for (let round = 0; round < PLACE_ROUNDS; round++) {
    let moved = false;
    for (let l = 1; l < layers.length; l++) moved = settle(l, up) || moved;
    for (let l = layers.length - 2; l >= 0; l--) moved = settle(l, down) || moved;
    if (!moved) break;
  }
  const minCross = Math.min(...cross);

  const along: number[] = [];
  const thickness: number[] = [];
  let at = 0;
  layers.forEach((vs, l) => {
    along[l] = at;
    thickness[l] = Math.max(0, ...vs.map((v) => vtx[v].a));
    at += thickness[l] + opts.layerGap;
  });

  const pos = new Map<number, { x: number; y: number }>();
  for (let v = 0; v < m; v++) {
    // Nodes of different sizes in one layer are centred on it.
    const a = along[vtx[v].layer] + (thickness[vtx[v].layer] - vtx[v].a) / 2;
    const b = cross[v] - minCross;
    pos.set(members[v], horizontal ? { x: a, y: b } : { x: b, y: a });
  }
  return pos;
}

/** Inversions between two adjacent layers = crossings of the edges joining them. */
function gapCrossings(upper: number[], down: number[][], where: number[]): number {
  const pairs: Array<[number, number]> = [];
  for (const u of upper) for (const v of down[u]) pairs.push([where[u], where[v]]);
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const size = pairs.reduce((mx, p) => Math.max(mx, p[1]), 0) + 2;
  const tree = new Array<number>(size).fill(0);
  let count = 0;
  pairs.forEach(([, to], i) => {
    let sum = 0;
    for (let k = to + 1; k > 0; k -= k & -k) sum += tree[k];
    count += i - sum;
    for (let k = to + 1; k < size; k += k & -k) tree[k]++;
  });
  return count;
}

/** One barycenter step for a layer, measured against the neighbours in `toward`.
 *  Vertices without such neighbours keep their slot; the rest fill the other slots
 *  in barycenter order (ties by previous position). */
function reorder(layer: number[], toward: number[][], where: number[], median: boolean) {
  const keyed: Array<{ v: number; bary: number; i: number }> = [];
  const slots: number[] = [];
  layer.forEach((v, i) => {
    const ns = toward[v];
    if (!ns.length) return;
    slots.push(i);
    const at = ns.map((u) => where[u]).sort((p, q) => p - q);
    const mid = at.length >> 1;
    const bary = median
      ? at.length % 2
        ? at[mid]
        : (at[mid - 1] + at[mid]) / 2
      : at.reduce((sum, x) => sum + x, 0) / at.length;
    keyed.push({ v, bary, i });
  });
  keyed.sort((p, q) => p.bary - q.bary || p.i - q.i);
  for (let s = 0; s < keyed.length; s++) layer[slots[s]] = keyed[s].v;
  for (let i = 0; i < layer.length; i++) where[layer[i]] = i;
}

/** Swap neighbours while that removes crossings with the layers on either side. */
function transpose(layers: number[][], up: number[][], down: number[][], where: number[]) {
  const against = (u: number, v: number, ns: number[][]) => {
    let c = 0;
    for (const x of ns[u]) for (const y of ns[v]) if (where[x] > where[y]) c++;
    return c;
  };
  for (let pass = 0; pass < 10; pass++) {
    let improved = false;
    for (const vs of layers) {
      for (let i = 0; i + 1 < vs.length; i++) {
        const u = vs[i];
        const v = vs[i + 1];
        const keep = against(u, v, up) + against(u, v, down);
        const swap = against(v, u, up) + against(v, u, down);
        if (swap < keep) {
          vs[i] = v;
          vs[i + 1] = u;
          where[v] = i;
          where[u] = i + 1;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
}

/** Place boxes of the given extents in order, `gap[i]` apart from the next, as
 *  close as possible (weighted least squares) to their wanted start positions.
 *  Overlapping runs are merged and moved together. */
function placeInOrder(want: number[], weight: number[], size: number[], gap: number[]): number[] {
  interface Run {
    first: number;
    count: number;
    w: number;
    q: number;
    len: number;
    x: number;
  }
  const runs: Run[] = [];
  want.forEach((t, i) => {
    let run: Run = { first: i, count: 1, w: weight[i], q: weight[i] * t, len: size[i], x: t };
    for (;;) {
      const prev = runs[runs.length - 1];
      if (!prev) break;
      const off = prev.len + gap[prev.first + prev.count - 1];
      if (prev.x + off <= run.x) break;
      prev.q += run.q - run.w * off;
      prev.w += run.w;
      prev.len = off + run.len;
      prev.count += run.count;
      prev.x = prev.q / prev.w;
      runs.pop();
      run = prev;
    }
    run.x = run.q / run.w;
    runs.push(run);
  });
  const out = new Array<number>(want.length);
  for (const run of runs) {
    let at = run.x;
    for (let k = 0; k < run.count; k++) {
      const i = run.first + k;
      out[i] = at;
      at += size[i] + gap[i];
    }
  }
  return out;
}
