import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";

/**
 * L1: what an agent has ADDED to the working tree since the baseline, as provisional nodes and edges. Pure and
 * client-safe. A ghost is display only: it never reaches a verdict, an alert, a share or a stored map.
 */
export interface Ghost {
  nodes: TwinNode[];
  edges: TwinEdge[];
  /** ids that were in the baseline and are gone now (listed, not drawn, in v1) */
  removed: string[];
}
export const EMPTY_GHOST: Ghost = { nodes: [], edges: [], removed: [] };

const edgeKey = (e: Pick<TwinEdge, "from" | "to" | "kind">) => `${e.from}|${e.to}|${e.kind}`;

/** What `current` has that `base` does not (and what `base` had that is gone). Both come from the SAME analyzer on the same tree, so ids are comparable. */
export function diffGraphs(base: TwinGraph, current: TwinGraph): Ghost {
  const baseIds = new Set(base.nodes.map((n) => n.id));
  const curIds = new Set(current.nodes.map((n) => n.id));
  const baseEdges = new Set(base.edges.map(edgeKey));
  return {
    nodes: current.nodes.filter((n) => !baseIds.has(n.id)),
    edges: current.edges.filter((e) => !baseEdges.has(edgeKey(e))),
    removed: base.nodes.filter((n) => !curIds.has(n.id)).map((n) => n.id),
  };
}

export const isEmptyGhost = (g: Ghost) => !g.nodes.length && !g.edges.length && !g.removed.length;

/**
 * Lay a ghost over the map being shown. A ghost node is kept only if its parent is on the shown map (or it is a
 * top-level block), so a ghost can never dangle; level comes from that parent, not from the local analysis. An edge is
 * kept only if both ends exist. Anything already on the map wins: a ghost never replaces a real node.
 */
export function mergeGhosts(graph: TwinGraph, ghost: Ghost): TwinGraph {
  if (!ghost.nodes.length && !ghost.edges.length) return graph;
  const have = new Map(graph.nodes.map((n) => [n.id, n]));
  const added: TwinNode[] = [];
  // parents first, so a new block and its new children arrive together
  for (const n of [...ghost.nodes].sort((a, b) => a.level - b.level)) {
    if (have.has(n.id)) continue;
    const parent = n.parentId ? have.get(n.parentId) : undefined;
    if (n.parentId && !parent) continue;
    const level = parent ? parent.level + 1 : 0;
    if (level > 2) continue;
    const g: TwinNode = { ...n, level: level as 0 | 1 | 2, state: "unknown", score: 0.5, spark: [], reasons: ["New in your working tree. Not committed or scanned yet."], provisional: true };
    have.set(g.id, g);
    added.push(g);
  }
  const edgeIds = new Set(graph.edges.map((e) => e.id));
  const seen = new Set(graph.edges.map(edgeKey));
  const edges: TwinEdge[] = [];
  for (const e of ghost.edges) {
    if (!have.has(e.from) || !have.has(e.to) || edgeIds.has(e.id) || seen.has(edgeKey(e))) continue;
    seen.add(edgeKey(e));
    edges.push({ ...e, throughput: 0.3, errorRate: 0, provisional: true });
  }
  if (!added.length && !edges.length) return graph;
  return { ...graph, nodes: [...graph.nodes, ...added], edges: [...graph.edges, ...edges] };
}

/** The map without any provisional parts: what every verdict, share and alert must be computed from. */
export function withoutGhosts(graph: TwinGraph): TwinGraph {
  if (!graph.nodes.some((n) => n.provisional) && !graph.edges.some((e) => e.provisional)) return graph;
  return { ...graph, nodes: graph.nodes.filter((n) => !n.provisional), edges: graph.edges.filter((e) => !e.provisional) };
}
