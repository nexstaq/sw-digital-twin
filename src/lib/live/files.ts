import { ancestry } from "@/lib/graph/nav";
import type { TwinGraph } from "@/lib/graph/types";
import { nodeFor } from "@/lib/security/map";
import type { LiveEvent } from "./events";

/**
 * The file level of "what changed": every file an agent wrote to, who, how often, and which block it belongs to. A block's
 * "2 files edited" is only ever the files that map to THAT block, not to a smaller one inside it, so drilling in shows
 * nothing new; this is the list that says which files they were. Pure: events and the map in, files out.
 */
export interface FileChange {
  path: string;
  /** the block the file resolves to, or null when no block cites it */
  nodeId: string | null;
  /** the agents that wrote to it, most writes first */
  agents: { agent: string; writes: number }[];
  writes: number;
  /** true if any write created it rather than edited it */
  created: boolean;
  lastTs: number;
}

const isWrite = (e: LiveEvent) => e.kind === "tool" && (e.op === "write" || e.op === "edit") && !!e.path;

export function fileChanges(events: readonly LiveEvent[], graph: TwinGraph, windowMs = Number.MAX_SAFE_INTEGER, now = Date.now()): FileChange[] {
  const byPath = new Map<string, { agents: Map<string, number>; created: boolean; lastTs: number }>();
  for (const e of events) {
    if (!isWrite(e) || now - e.ts > windowMs) continue;
    const cur = byPath.get(e.path!) ?? { agents: new Map<string, number>(), created: false, lastTs: 0 };
    const a = e.agent ?? "main";
    cur.agents.set(a, (cur.agents.get(a) ?? 0) + 1);
    cur.created ||= e.op === "write";
    cur.lastTs = Math.max(cur.lastTs, e.ts);
    byPath.set(e.path!, cur);
  }
  return [...byPath].map(([path, v]) => ({
    path,
    nodeId: nodeFor(graph, { path }) ?? null,
    agents: [...v.agents].map(([agent, writes]) => ({ agent, writes })).sort((a, b) => b.writes - a.writes || a.agent.localeCompare(b.agent)),
    writes: [...v.agents.values()].reduce((s, n) => s + n, 0),
    created: v.created,
    lastTs: v.lastTs,
  })).sort((a, b) => b.lastTs - a.lastTs || a.path.localeCompare(b.path));
}

/** Files that resolve to `nodeId` itself (`self`) and files that resolve to something inside it (`inside`, with the inner block's id). */
export function filesFor(files: readonly FileChange[], graph: TwinGraph, nodeId: string): { self: FileChange[]; inside: FileChange[] } {
  const self: FileChange[] = [], inside: FileChange[] = [];
  for (const f of files) {
    if (!f.nodeId) continue;
    if (f.nodeId === nodeId) self.push(f);
    else if (ancestry(graph, f.nodeId).includes(nodeId)) inside.push(f);
  }
  return { self, inside };
}
