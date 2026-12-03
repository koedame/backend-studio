// Pure graph helpers for the diagram layouts (erd-layout.ts), split out so the edge
// preprocessing can be unit-tested on its own.

export interface GraphEdge {
  from: string;
  to: string;
}

/** Build the placement edge list from a relation list: drop self-loops and edges to
 *  unknown nodes (they'd add stray spacing or break layout), and collapse
 *  parallel edges to one (they don't change the layering). Placement-only — the
 *  caller's router still draws every original relation. */
export function dedupeGraphEdges(ids: Set<string>, edges: GraphEdge[]): GraphEdge[] {
  const seen = new Set<string>();
  const out: GraphEdge[] = [];
  for (const e of edges) {
    if (e.from === e.to || !ids.has(e.from) || !ids.has(e.to)) continue;
    const key = `${e.from} ${e.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: e.from, to: e.to });
  }
  return out;
}
