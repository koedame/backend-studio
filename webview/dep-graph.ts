// Pure helpers for the dependency graph (package detail panel). The graph data
// comes from the host (packages.tree); this decides what to emphasize so a
// vulnerable dependency's path stands out. Kept separate from the React
// component so it unit-tests directly.

export interface GraphNode {
  id: string;
  version: string;
  /** Number of known advisories affecting this resolved version (0 = clean). */
  vulns: number;
  /** True when this package is one of the workspace's own packages. */
  internal: boolean;
}

export interface GraphEdge {
  from: string;
  to: string;
}

export const edgeKey = (e: GraphEdge): string => `${e.from}->${e.to}`;

/** The nodes and edges that lie on a path from somewhere to a vulnerable package
 *  — i.e. every package that can reach a vulnerable dependency, and the edges
 *  between them. Found by walking the edges backwards from each vulnerable node,
 *  so it's cycle-safe. When nothing is vulnerable, both sets are empty and the
 *  caller draws the whole graph at full strength (highlighting nothing). */
export function markVulnPaths(nodes: GraphNode[], edges: GraphEdge[]): { nodes: Set<string>; edges: Set<string> } {
  const vulnerable = nodes.filter((n) => n.vulns > 0).map((n) => n.id);
  if (vulnerable.length === 0) return { nodes: new Set(), edges: new Set() };

  // Reverse adjacency (to → its dependents) to walk toward the root.
  const rev = new Map<string, string[]>();
  for (const e of edges) {
    const arr = rev.get(e.to);
    if (arr) arr.push(e.from);
    else rev.set(e.to, [e.from]);
  }

  const onPath = new Set<string>(vulnerable);
  const queue = [...vulnerable];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const from of rev.get(id) ?? []) {
      if (!onPath.has(from)) {
        onPath.add(from);
        queue.push(from);
      }
    }
  }

  const edgeSet = new Set<string>();
  for (const e of edges) {
    // An edge leads toward a vulnerability when its target can reach one. Its
    // source is then necessarily on a path too (it was added walking backward).
    if (onPath.has(e.to) && onPath.has(e.from)) edgeSet.add(edgeKey(e));
  }
  return { nodes: onPath, edges: edgeSet };
}
