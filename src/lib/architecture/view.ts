import { childrenOf } from "@/lib/graph/fixture";
import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";

/** The synthetic groups that the Architecture lens opens up at the top level, so links can reach the real data store or service. */
const EXPANDED = new Set(["cl:data", "cl:external"]);

/** What the map shows at one level. In the Architecture lens the top level shows the data stores and external services themselves, not their group boxes. */
export function visibleNodes(graph: TwinGraph, parentId: string | null, architecture: boolean): TwinNode[] {
  const base = childrenOf(graph, parentId);
  // a map stored before links kept their parts stays as it was, so no link disappears into a hidden group
  if (!architecture || parentId !== null || !graph.edges.some((e) => e.parts?.length)) return base;
  return base.flatMap((n) => (EXPANDED.has(n.id) ? childrenOf(graph, n.id) : [n]));
}

/** A link as drawn: the merged edge, or one of its exact parts. `base` is the id of the stored edge (risk, evidence and verdict use it). */
export interface DisplayEdge { id: string; base: string; from: string; to: string; kind: TwinEdge["kind"]; throughput: number; errorRate: number; part?: number }

/**
 * Edges between the visible blocks. A stored edge whose ends are both visible is drawn as is. One whose end is hidden inside
 * an opened group is drawn from its parts instead (a service to one table). Drawing only; nothing here changes the graph.
 */
export function displayEdges(graph: TwinGraph, visible: TwinNode[], architecture: boolean): DisplayEdge[] {
  const ids = new Set(visible.map((v) => v.id));
  const out = new Map<string, DisplayEdge>();
  for (const e of graph.edges) {
    if (ids.has(e.from) && ids.has(e.to)) { out.set(`${e.from}>${e.to}>${e.kind}`, { id: e.id, base: e.id, from: e.from, to: e.to, kind: e.kind, throughput: e.throughput, errorRate: e.errorRate }); continue; }
    if (!architecture || !e.parts) continue;
    e.parts.forEach((p, i) => {
      if (!ids.has(p.from) || !ids.has(p.to)) return;
      const k = `${p.from}>${p.to}>${p.kind}`;
      if (!out.has(k)) out.set(k, { id: `${e.id}~${i}`, base: e.id, from: p.from, to: p.to, kind: p.kind, throughput: e.throughput, errorRate: e.errorRate, part: i });
    });
  }
  return [...out.values()];
}
