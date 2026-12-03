// Build the transitive dependency subtree rooted at one package, for the detail
// panel's dependency graph. Pure (operates on an already-built name→deps map) so
// it unit-tests directly; the host assembles the map per ecosystem (a lock file
// is a full graph already; npm walks node_modules) and audits the nodes.
//
// The graph is bounded: a real transitive tree can be thousands of nodes, which
// is neither useful in a side panel nor cheap to audit. We BFS from the root so
// the closest dependencies are kept first, cap the node count, and flag when the
// tree was cut — honest truncation rather than a silent partial view.

/** One package in the graph: its name (id) and resolved version (may be "" when
 *  the ecosystem/lock doesn't pin it). */
export interface DepNode {
  id: string;
  version: string;
}

export interface DepEdge {
  from: string;
  to: string;
}

export interface Subtree {
  root: string;
  nodes: DepNode[];
  edges: DepEdge[];
  /** True when the node cap stopped the walk before the whole tree was included. */
  truncated: boolean;
}

/** BFS the dependency graph from `root`, keeping at most `cap` distinct packages.
 *  A package reached more than once appears once (deduped by name); cycles are
 *  therefore safe. Edges to packages dropped by the cap are removed, so every
 *  edge connects two included nodes. A name absent from `depsMap` still becomes a
 *  node (a leaf with unknown version) — we show that it's depended on even when
 *  its own resolution is missing. */
export function buildSubtree(
  depsMap: Record<string, { version: string; deps: string[] }>,
  root: string,
  cap: number,
): Subtree {
  const nodes: DepNode[] = [];
  const edges: DepEdge[] = [];
  const included = new Set<string>([root]);
  const queue: string[] = [root];
  let truncated = false;

  while (queue.length) {
    const name = queue.shift() as string;
    const info = depsMap[name];
    nodes.push({ id: name, version: info?.version ?? "" });
    for (const dep of info?.deps ?? []) {
      if (!included.has(dep)) {
        if (included.size >= cap) {
          truncated = true;
          continue; // don't include this dep (and don't record a dangling edge)
        }
        included.add(dep);
        queue.push(dep);
      }
      edges.push({ from: name, to: dep });
    }
  }

  // An edge may still point at a name the cap excluded (queued sibling reached the
  // cap first); drop those so every edge has two real endpoints.
  const present = new Set(nodes.map((n) => n.id));
  return { root, nodes, edges: edges.filter((e) => present.has(e.from) && present.has(e.to)), truncated };
}
