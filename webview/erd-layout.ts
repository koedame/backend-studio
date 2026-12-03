import type { Placed } from "./diagram";
import { dedupeGraphEdges } from "./erd-graph.ts";
import { type LayeredOptions, layeredLayout } from "./layered-layout.ts";
import { routeEdges } from "./orthogonal-route.ts";

// Topology-aware placement for every node-and-edge screen: tables are assigned to
// layers by their FK graph so related tables sit near each other and edges read
// left→right with few crossings — the readability win this borrows from Liam ERD.
// The layered algorithm itself is layered-layout.ts; this file adapts it to the
// screens (box sizes, nesting, padding). It returns node positions only — edges
// keep the callers' own orthogonal router (diagram.tsx), so the FK→right / PK→left
// convention is preserved.

export interface LayoutNode {
  id: string;
  w: number;
  h: number;
}
export interface LayoutEdge {
  from: string;
  to: string;
}
export interface ErdLayout {
  placed: Map<string, Placed>;
  width: number;
  height: number;
}

export interface LayoutOptions extends LayeredOptions {
  /** Inner margin of each compound box; the top one leaves room for its label. */
  padding: { top: number; left: number; bottom: number; right: number };
  /** Also route the edges around the boxes and nodes just placed. */
  routes: boolean;
}

// Margin around the whole drawing.
const ROOT_PAD = 12;
const BOX_PAD = { top: 40, left: 18, bottom: 18, right: 18 };

// direction RIGHT lays the FK-source on the left and the referenced (PK) target
// on the right — which is the non-wrapping arrangement for our edge router
// (FK exits right, PK enters left). Spacing values are tuned for table cards.
const LAYOUT_OPTIONS: LayoutOptions = {
  direction: "RIGHT",
  layerGap: 120,
  nodeGap: 40,
  componentGap: 60,
  padding: BOX_PAD,
  routes: false,
};

// A dependency graph (package detail panel) reads better top-down in a narrow
// side panel and has smaller nodes than table cards, so it uses tighter spacing.
export const DEP_GRAPH_OPTIONS: LayoutOptions = {
  direction: "DOWN",
  layerGap: 44,
  nodeGap: 20,
  componentGap: 32,
  padding: BOX_PAD,
  routes: false,
};

// Deploy topology (Platform area): left-to-right flow (internet → services →
// resources), compact nodes.
export const PLATFORM_GRAPH_OPTIONS: LayoutOptions = {
  direction: "RIGHT",
  layerGap: 96,
  nodeGap: 28,
  componentGap: 48,
  padding: BOX_PAD,
  routes: false,
};

/** Lay nodes out by their edge graph with the layered algorithm. Returns node
 *  positions only — the caller's router (diagram.tsx) draws the edges. Shared by
 *  the ERD (relationship graph) and the dependency graph; `options` frames it. */
export async function layoutGraph(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  options: LayoutOptions,
): Promise<ErdLayout> {
  if (nodes.length === 0) return { placed: new Map(), width: 0, height: 0 };

  // Dedupe parallel relations and drop self-loops: neither changes the layering,
  // and self-loops would only add stray spacing. The router still draws every
  // relation from the full list — this graph is for placement only.
  const res = layeredLayout(nodes, dedupeGraphEdges(new Set(nodes.map((n) => n.id)), edges), options);
  const placed = new Map<string, Placed>();
  for (const n of nodes) {
    const p = res.pos.get(n.id) as { x: number; y: number };
    placed.set(n.id, { id: n.id, x: p.x + ROOT_PAD, y: p.y + ROOT_PAD, w: n.w, h: n.h });
  }
  return { placed, width: res.width + 2 * ROOT_PAD, height: res.height + 2 * ROOT_PAD };
}

/** Lay tables out by their relationship graph (FK→right, PK→left). Returns the
 *  same shape the old grid packer did so the rest of the ERD is unchanged. */
export function layoutErd(nodes: LayoutNode[], edges: LayoutEdge[]): Promise<ErdLayout> {
  return layoutGraph(nodes, edges, LAYOUT_OPTIONS);
}

export interface NestedGroup {
  id: string;
  children: LayoutNode[];
}
export interface NestedLayout {
  /** Box bounds for each group (absolute), e.g. a network enclosing its services. */
  groups: Map<string, Placed>;
  /** Every grouped child node, in absolute canvas coordinates. */
  nodes: Map<string, Placed>;
  /** Top-level nodes that belong to no group (e.g. volumes). */
  loose: Map<string, Placed>;
  width: number;
  height: number;
}

// Infra (Containers topology): same layered engine as the ERD, but hierarchical —
// services are laid out inside their network's box while cross-network edges are
// still minimized. A bigger label gutter at the top of each box leaves room for
// the network name.
export const INFRA_OPTIONS: LayoutOptions = {
  direction: "RIGHT",
  layerGap: 70,
  nodeGap: 28,
  componentGap: 40,
  padding: { top: 40, left: 16, bottom: 16, right: 16 },
  routes: false,
};

// Architecture overview (Infrastructure area): arbitrary-depth containment
// (provider ⊃ network ⊃ subnet ⊃ resource), so it uses the recursive layout
// below rather than the one-level layoutNested.
export const ARCH_OPTIONS: LayoutOptions = {
  // DOWN: module boxes are wide (they contain resource rows laid out LR), so a
  // left-to-right chain of them becomes one unreadably wide strip. Stacking the
  // module tiers vertically (entry on top, data below — the way architecture
  // diagrams read) keeps the canvas near screen aspect and the fit zoom usable.
  direction: "DOWN",
  layerGap: 48,
  nodeGap: 26,
  componentGap: 40,
  // The architecture view draws these routes instead of the local router's: they
  // avoid the boxes the local router can't see.
  routes: true,
  padding: { top: 40, left: 18, bottom: 18, right: 18 },
};

/** A node in an arbitrarily deep containment tree: with `children` it becomes a
 *  compound box (sized by its content), without it's a leaf of the given size.
 *  Empty boxes keep their explicit w/h so a declared-but-empty container (e.g. a
 *  subnet with no members) still draws. */
export interface HierNode {
  id: string;
  w?: number;
  h?: number;
  children?: HierNode[];
}
export interface HierLayout {
  /** Every compound box, absolute canvas bounds, any depth. */
  boxes: Map<string, Placed>;
  /** Every leaf node, absolute canvas coordinates. */
  nodes: Map<string, Placed>;
  /** Orthogonal edge routes (absolute points), keyed "from->to", when the options
   *  ask for them. Unlike the local router, these go around the nodes and
   *  compound boxes just placed — for box-heavy diagrams (IaC architecture) lines
   *  must not disappear behind boxes, so the caller draws these instead. */
  routes: Map<string, Array<[number, number]>>;
  width: number;
  height: number;
}

/** Recursive layered layout for arbitrary-depth containment: each box is laid out
 *  from the inside out (its children first, then the box is sized around them and
 *  placed among its siblings as one node). An edge between nodes in different
 *  boxes is drawn between the two boxes' ancestors that are siblings, so
 *  cross-box edges still drive the layering. Positions come back absolute. The
 *  single compound implementation — the one-level layoutNested below adapts onto it. */
export async function layoutHierarchy(
  roots: HierNode[],
  edges: LayoutEdge[],
  options: LayoutOptions,
): Promise<HierLayout> {
  // A box is any node that *declares* children (even an empty list — a declared
  // container with no members still draws as a box, sized by its explicit w/h).
  const parentOf = new Map<string, string | null>();
  const boxIds = new Set<string>();
  const walk = (n: HierNode, parent: string | null) => {
    parentOf.set(n.id, parent);
    if (n.children) {
      boxIds.add(n.id);
      for (const c of n.children) walk(c, n.id);
    }
  };
  for (const r of roots) walk(r, null);

  // Edges may touch boxes too (a module box referencing another module box).
  const pairs = dedupeGraphEdges(new Set(parentOf.keys()), edges);
  const chain = (id: string) => {
    const out: string[] = [];
    for (let c: string | null = id; c; c = parentOf.get(c) ?? null) out.unshift(c);
    return out;
  };
  const levelEdges = new Map<string | null, LayoutEdge[]>();
  const levelSeen = new Set<string>();
  for (const e of pairs) {
    const a = chain(e.from);
    const b = chain(e.to);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (i >= a.length || i >= b.length) continue; // one contains the other
    const level = i > 0 ? a[i - 1] : null;
    const k = `${level}\0${a[i]}\0${b[i]}`;
    if (levelSeen.has(k)) continue;
    levelSeen.add(k);
    const list = levelEdges.get(level) ?? [];
    list.push({ from: a[i], to: b[i] });
    levelEdges.set(level, list);
  }

  const { top, left, bottom, right } = options.padding;
  const offsets = new Map<string | null, Map<string, { x: number; y: number }>>();
  const boxSize = new Map<string, { w: number; h: number }>();
  const place = (container: string | null, kids: HierNode[]) => {
    const dims: LayoutNode[] = kids.map((k) => {
      if (!k.children?.length) return { id: k.id, w: k.w ?? 0, h: k.h ?? 0 };
      const inner = place(k.id, k.children);
      const size = { w: inner.width + left + right, h: inner.height + top + bottom };
      boxSize.set(k.id, size);
      return { id: k.id, ...size };
    });
    const res = layeredLayout(dims, levelEdges.get(container) ?? [], options);
    offsets.set(container, res.pos);
    return res;
  };
  const rootLevel = place(null, roots);

  const boxes = new Map<string, Placed>();
  const nodes = new Map<string, Placed>();
  const settle = (kids: HierNode[], container: string | null, ox: number, oy: number) => {
    const pos = offsets.get(container) as Map<string, { x: number; y: number }>;
    for (const k of kids) {
      const p = pos.get(k.id) as { x: number; y: number };
      const x = ox + p.x;
      const y = oy + p.y;
      const size = boxSize.get(k.id);
      if (size) {
        boxes.set(k.id, { id: k.id, x, y, ...size });
        settle(k.children as HierNode[], k.id, x + left, y + top);
      } else {
        (boxIds.has(k.id) ? boxes : nodes).set(k.id, { id: k.id, x, y, w: k.w ?? 0, h: k.h ?? 0 });
      }
    }
  };
  settle(roots, null, ROOT_PAD, ROOT_PAD);

  const routes = options.routes
    ? routeEdges(
        [...boxes.values(), ...nodes.values()].map((p) => ({
          ...p,
          parent: parentOf.get(p.id) ?? null,
          box: boxes.has(p.id),
        })),
        pairs,
        options.direction,
      )
    : new Map<string, Array<[number, number]>>();

  return { boxes, nodes, routes, width: rootLevel.width + 2 * ROOT_PAD, height: rootLevel.height + 2 * ROOT_PAD };
}

/** One-level containment: `groups` become parent boxes containing their child
 *  nodes, `loose` nodes sit at the top level, `edges` (across boxes) are
 *  minimized together. Used by the Containers topology. A thin adapter over
 *  layoutHierarchy so there is exactly one compound implementation — padding,
 *  edge dedupe and coordinate folding can't drift between the Containers topology
 *  and the IaC architecture view. */
export async function layoutNested(
  groups: NestedGroup[],
  loose: LayoutNode[],
  edges: LayoutEdge[],
  options: LayoutOptions,
): Promise<NestedLayout> {
  const roots: HierNode[] = [
    ...groups.map((g) => ({ id: g.id, children: g.children.map((c) => ({ id: c.id, w: c.w, h: c.h })) })),
    ...loose.map((n) => ({ id: n.id, w: n.w, h: n.h })),
  ];
  const res = await layoutHierarchy(roots, edges, options);
  const looseIds = new Set(loose.map((n) => n.id));
  const nodes = new Map<string, Placed>();
  const looseOut = new Map<string, Placed>();
  for (const [id, p] of res.nodes) (looseIds.has(id) ? looseOut : nodes).set(id, p);
  return { groups: res.boxes, nodes, loose: looseOut, width: res.width, height: res.height };
}
