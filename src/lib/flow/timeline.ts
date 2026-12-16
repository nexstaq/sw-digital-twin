import type { TwinGraph } from "@/lib/graph/types";
import { ACTIVE_MS, purposesOf, type LiveEvent } from "@/lib/live/events";
import { nodeFor } from "@/lib/security/map";
import type { FlowHandoff, FlowLane, FlowMark, FlowModel, OpKind } from "./types";

const lastTwo = (p: string) => p.split("/").filter(Boolean).slice(-2).join("/");
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

interface Acc { lane: FlowLane; first: number; last: number; stop?: number; ended: boolean }

/** Build flow: one lane per agent (main + each subagent), marks for every tool call, handoffs for every subagent start. Pure. */
export function buildFlow(events: readonly LiveEvent[], graph: TwinGraph, now: number = Date.now()): FlowModel {
  if (!events.length) return { start: now, end: now + 1000, lanes: [], handoffs: [], ticks: [] };
  const evs = [...events].sort((a, b) => a.ts - b.ts || a.seq - b.seq);

  const accs = new Map<string, Acc>();
  const order: string[] = [];
  const mk = (key: string, name: string, role: "main" | "subagent", ts: number): Acc => {
    let a = accs.get(key);
    if (!a) {
      a = { lane: { key, name, role, start: ts, end: ts, active: false, marks: [] }, first: ts, last: ts, ended: false };
      accs.set(key, a);
      order.push(key);
    }
    return a;
  };
  const main = mk("main", "main", "main", evs[0].ts);
  const purposes = purposesOf(evs);
  const handoffs: FlowHandoff[] = [];

  for (const e of evs) {
    const sub = e.agentId ?? (e.agent && e.agent !== "main" ? e.agent : undefined);
    const isSubEvent = e.kind === "subagent_start" || e.kind === "subagent_stop";
    if (isSubEvent) {
      const key = e.agentId ?? e.agent;
      if (!key) continue;
      const a = mk(key, e.agent ?? key, "subagent", e.ts);
      a.last = Math.max(a.last, e.ts);
      if (e.kind === "subagent_start") {
        a.first = Math.min(a.first, e.ts);
        handoffs.push({ id: `${e.session}:${e.seq}`, ts: e.ts, from: "main", to: key });
      } else a.stop = e.ts;
      continue;
    }
    const acc = sub ? mk(sub, e.agent ?? sub, "subagent", e.ts) : main;
    acc.last = Math.max(acc.last, e.ts);
    if (acc === main) {
      main.first = Math.min(main.first, e.ts);
      if (e.kind === "session_end") main.ended = true;
    }
    if (e.kind !== "tool") continue;
    const op = e.op ?? "other";
    const kind: OpKind = op === "write" || op === "edit" ? "write" : op === "read" ? "read" : op === "run" ? "run" : "other";
    const mark: FlowMark = { id: `${e.session}:${e.seq}`, ts: e.ts, kind, label: "" };
    if (kind === "run") mark.label = "ran a command";
    else if (e.tool === "Agent" || e.tool === "Task") mark.label = e.label ? `delegated: ${e.label}` : "delegated work";
    else if (e.tool === "Skill" && e.label) {
      mark.label = `skill: ${e.label}`;
      if (!(acc.lane.skills ??= []).includes(e.label)) acc.lane.skills.push(e.label);
    }
    else {
      const id = e.path && (kind === "write" || kind === "read") ? nodeFor(graph, { path: e.path }) : null;
      const n = id ? graph.nodes.find((x) => x.id === id) : undefined;
      if (n) { mark.nodeId = n.id; mark.label = n.label; }
      else mark.label = e.path ? lastTwo(e.path) : kind === "other" ? (e.tool ?? "did something") : kind;
    }
    if (kind === "write") mark.created = op === "write";
    acc.lane.marks.push(mark);
  }

  const start = evs[0].ts;
  let end = evs[evs.length - 1].ts;
  if (end === start) end = start + 1000;

  for (const a of accs.values()) if (a.lane.role === "subagent" && purposes.has(a.lane.key)) a.lane.purpose = purposes.get(a.lane.key);
  const lanes: FlowLane[] = order.map((k) => accs.get(k)!).sort((a, b) => {
    if (a.lane.role !== b.lane.role) return a.lane.role === "main" ? -1 : 1;
    return a.first - b.first;
  }).map((a) => {
    const l = a.lane;
    l.start = a.first;
    l.end = l.role === "subagent" && a.stop !== undefined ? a.stop : a.last;
    const finished = l.role === "main" ? a.ended : a.stop !== undefined;
    l.active = !finished && end - a.last <= ACTIVE_MS;
    return l;
  });

  const ticks = Array.from({ length: 5 }, (_, i) => {
    const ts = Math.round(start + ((end - start) * i) / 4);
    return { ts, label: clock(ts - start) };
  });
  return { start, end, lanes, handoffs, ticks };
}
