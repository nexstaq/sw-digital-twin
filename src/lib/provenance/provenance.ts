import { ancestry } from "@/lib/graph/nav";
import type { TwinGraph } from "@/lib/graph/types";
import { nodeFor } from "@/lib/security/map";
import type { LiveEvent } from "@/lib/live/events";

/** Provenance: which agent wrote to which block. Contract shared by the provenance lib, the chips and the operations ticker. */
export interface AgentShare { agent: string; writes: number; lastTs: number }

const PALETTE = ["#5eb3ff", "#f6ad55", "#68d391", "#f687b3", "#b794f6", "#4fd1c5", "#fc8181", "#ecc94b"];
/** A stable colour per agent name, so the roster, the block chips and the ticker all agree. "main" is always the first colour. */
export function agentColor(name: string): string {
  if (name === "main") return PALETTE[0]!;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[1 + (h % (PALETTE.length - 1))]!;
}

/** node id -> the agents that wrote to it (and, so a collapsed parent still shows it, to anything inside it), most writes first. TODO: implemented by the lib agent. */
export function provenance(events: readonly LiveEvent[], graph: TwinGraph): Map<string, AgentShare[]> {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const acc = new Map<string, Map<string, AgentShare>>();
  const cache = new Map<string, string[]>();
  for (const e of events) {
    if (e.kind !== "tool" || (e.op !== "write" && e.op !== "edit") || !e.path) continue;
    let chain = cache.get(e.path);
    if (!chain) {
      const id = nodeFor(graph, { path: e.path });
      chain = id && ids.has(id) ? [...ancestry(graph, id), id] : [];
      cache.set(e.path, chain);
    }
    const agent = e.agent ?? "main";
    for (const nid of new Set(chain)) {
      let per = acc.get(nid);
      if (!per) acc.set(nid, (per = new Map()));
      const s = per.get(agent);
      if (s) { s.writes++; if (e.ts > s.lastTs) s.lastTs = e.ts; }
      else per.set(agent, { agent, writes: 1, lastTs: e.ts });
    }
  }
  const out = new Map<string, AgentShare[]>();
  for (const [id, per] of acc) out.set(id, [...per.values()].sort((a, b) => b.writes - a.writes || a.agent.localeCompare(b.agent)));
  return out;
}
