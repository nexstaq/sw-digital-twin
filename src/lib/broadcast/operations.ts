import type { TwinGraph } from "@/lib/graph/types";
import { purposesOf, type LiveEvent } from "@/lib/live/events";
import { nodeFor } from "@/lib/security/map";

export interface OpLine {
  id: string;
  ts: number;
  agent: string;
  kind: "write" | "read" | "run" | "agent" | "session";
  verb: string;
  target: string;
  nodeId?: string;
}

const lastTwo = (path: string) => path.split("/").filter(Boolean).slice(-2).join("/");

/** Every operation an agent performed, as plain lines, newest first. Never includes command text. */
export function operationLines(events: readonly LiveEvent[], graph: TwinGraph, limit = 30): OpLine[] {
  const purposes = purposesOf(events);
  const labels = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const out: OpLine[] = [];
  for (const e of events) {
    const base = { id: `${e.session}:${e.seq}`, ts: e.ts, agent: e.agent ?? "main" };
    if (e.kind === "session_start") out.push({ ...base, kind: "session", verb: "started a session", target: "" });
    else if (e.kind === "session_end") out.push({ ...base, kind: "session", verb: "ended the session", target: "" });
    else if (e.kind === "subagent_start") out.push({ ...base, kind: "agent", verb: "started", target: (e.agentId && purposes.get(e.agentId)) || base.agent });
    else if (e.kind === "subagent_stop") out.push({ ...base, kind: "agent", verb: "finished", target: (e.agentId && purposes.get(e.agentId)) || base.agent });
    else if (e.kind === "tool") {
      if ((e.tool === "Agent" || e.tool === "Task") && e.label) { out.push({ ...base, kind: "agent", verb: "delegated", target: e.label }); continue; }
      if (e.tool === "Skill" && e.label) { out.push({ ...base, kind: "agent", verb: "used skill", target: e.label }); continue; }
      if (e.op === "run") { out.push({ ...base, kind: "run", verb: "ran a command", target: "" }); continue; }
      if (e.op !== "write" && e.op !== "edit" && e.op !== "read") continue;
      const kind = e.op === "read" ? "read" : "write";
      const verb = e.op === "write" ? "wrote" : e.op === "edit" ? "edited" : "read";
      const nodeId = e.path ? nodeFor(graph, { path: e.path }) ?? undefined : undefined;
      const target = (nodeId && labels.get(nodeId)) || (e.path ? lastTwo(e.path) : "");
      out.push({ ...base, kind, verb, target, ...(nodeId ? { nodeId } : {}) });
    }
  }
  return out.sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id, undefined, { numeric: true })).slice(0, Math.max(0, limit));
}
