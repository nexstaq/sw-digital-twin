import { z } from "zod";
import { nodeFor } from "@/lib/security/map";
import type { TwinGraph } from "@/lib/graph/types";
import type { OverlayMark } from "@/lib/security/overlay";

/**
 * L0: live agent sessions. A local Claude Code hook (scripts/claude-live-hook.mjs) reduces each hook payload to this
 * small shape and posts it. The server only ever sees WHO did WHAT to WHICH repo-relative path: never file contents,
 * never a prompt, never a tool's output. Timestamps are stamped by the server, not trusted from the client.
 */
export const LiveEventInput = z.strictObject({
  session: z.string().trim().min(1).max(80),
  kind: z.enum(["session_start", "session_end", "tool", "subagent_start", "subagent_stop"]),
  /** "main" for the top-level session, otherwise the subagent's type (e.g. "Explore") */
  agent: z.string().trim().min(1).max(60).optional(),
  agentId: z.string().trim().min(1).max(80).optional(),
  tool: z.string().trim().min(1).max(40).optional(),
  op: z.enum(["read", "write", "edit", "run", "other"]).optional(),
  path: z.string().max(500).optional(),
  /** a SHORT human label, never a prompt: for a spawn, the description its caller gave it ("Add provenance lib"); for a Skill call, the skill's name */
  label: z.string().max(200).transform((v) => cleanLabel(v)).optional(),
  /** on a spawn call: the id of the subagent it started, so the description can be tied to that exact lane */
  spawns: z.string().trim().min(1).max(80).optional(),
});
/** One line, no control characters, at most 80 characters: a label is for reading, not a place to carry text. */
export function cleanLabel(raw: string): string | undefined {
  const t = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return t || undefined;
}

export type LiveEventInput = z.infer<typeof LiveEventInput>;

export interface LiveEvent extends Omit<LiveEventInput, "path"> { seq: number; ts: number; path?: string }

/** A repo-relative POSIX path, or undefined if it is absolute, escapes the repo, or is empty. Never throws. */
export function cleanPath(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const p = raw.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.split("/").some((s) => s === ".." || s === "")) return undefined;
  return p;
}

export const LIVE_RETAIN_MS = 30 * 60_000;
export const ACTIVE_MS = 20_000; // an agent that acted this recently reads as "working"
export const IDLE_MS = 5 * 60_000; // quiet this long and it drops off the roster unless its session is still open

export interface AgentRow {
  key: string;
  /** what this subagent was asked to do, in the caller's own few words (the spawn call's description) */
  purpose?: string;
  session: string;
  name: string;
  state: "working" | "idle" | "done";
  lastTool?: string;
  lastPath?: string;
  lastTs: number;
  startedAt: number;
  edits: number;
  reads: number;
}

/** subagent id -> what it was started to do, from the spawn calls that named it. */
export function purposesOf(events: readonly LiveEvent[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of events) if (e.kind === "tool" && e.spawns && e.label) m.set(e.spawns, e.label);
  return m;
}

/** The roster: one row per (session, agent). Pure, derived from the event log, so a reload and a replay agree. */
export function rosterFrom(events: readonly LiveEvent[], now = Date.now()): AgentRow[] {
  const rows = new Map<string, AgentRow>();
  const ended = new Set<string>();
  const purposes = purposesOf(events);
  for (const e of events) {
    if (e.kind === "session_end") { ended.add(e.session); continue; }
    const name = e.agent ?? "main";
    const key = `${e.session}:${e.agentId ?? name}`;
    const row = rows.get(key) ?? { key, session: e.session, name, state: "idle", lastTs: e.ts, startedAt: e.ts, edits: 0, reads: 0, ...(e.agentId && purposes.get(e.agentId) ? { purpose: purposes.get(e.agentId) } : {}) };
    if (e.kind === "subagent_stop") row.state = "done";
    else if (row.state === "done" && e.kind === "tool") row.state = "idle";
    row.lastTs = Math.max(row.lastTs, e.ts);
    if (e.kind === "tool") {
      row.lastTool = e.tool; row.lastPath = e.path; // the path of THIS call, never a stale one from an earlier tool
      if (e.op === "write" || e.op === "edit") row.edits++; else if (e.op === "read") row.reads++;
    }
    rows.set(key, row);
  }
  return [...rows.values()]
    .map((r) => ({ ...r, state: r.state === "done" || ended.has(r.session) ? ("done" as const) : now - r.lastTs <= ACTIVE_MS ? ("working" as const) : ("idle" as const) }))
    .filter((r) => r.state !== "idle" || now - r.lastTs <= IDLE_MS)
    .sort((a, b) => b.lastTs - a.lastTs);
}

/** Map blocks an agent is writing to right now, with how far each is into its fade-out. Reads do not count: only changes light the map. */
export function liveMarks(events: readonly LiveEvent[], graph: TwinGraph, windowMs: number, now = Date.now()): Map<string, OverlayMark> {
  const latest = new Map<string, number>();
  for (const e of events) {
    if (e.kind !== "tool" || (e.op !== "write" && e.op !== "edit") || !e.path) continue;
    const age = now - e.ts;
    if (age < 0 || age > windowMs) continue;
    const id = nodeFor(graph, { path: e.path });
    if (id && e.ts > (latest.get(id) ?? 0)) latest.set(id, e.ts);
  }
  return new Map([...latest].map(([id, ts]) => [id, { verdict: "working" as const, age: (now - ts) / windowMs }]));
}

const DRAFT_PREFIX = "draft:";
const CONTAINER_DIRS = new Set(["apps", "packages", "services", "libs", "lib", "modules", "workers", "functions"]);
export const isDraftId = (id: string) => id.startsWith(DRAFT_PREFIX);

export interface DraftBlock { id: string; dir: string; files: number; lastTs: number }

/** The folder a brand-new component would live in: `services/billing` for `services/billing/x.ts`, else the top folder. */
function draftDir(path: string): string | null {
  const parts = path.split("/");
  if (parts.length < 2) return null; // a file at the repo root belongs to the repo, not to a new block
  return CONTAINER_DIRS.has(parts[0]) && parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

/**
 * L1: folders an agent is creating that the last scan knows nothing about. A written path counts only if NO node cites any
 * file in or above that folder (other than at the repo root), so editing existing code never makes a draft. Pure.
 */
export function draftBlocks(events: readonly LiveEvent[], graph: TwinGraph, windowMs: number, now = Date.now()): DraftBlock[] {
  const known = new Set<string>();
  for (const n of graph.nodes) for (const e of n.evidence) { const i = e.path.lastIndexOf("/"); if (i > 0) known.add(e.path.slice(0, i)); }
  const covered = (dir: string) => [...known].some((k) => k === dir || k.startsWith(`${dir}/`) || dir.startsWith(`${k}/`));
  const out = new Map<string, DraftBlock & { paths: Set<string> }>();
  for (const e of events) {
    if (e.kind !== "tool" || (e.op !== "write" && e.op !== "edit") || !e.path) continue;
    const age = now - e.ts;
    if (age < 0 || age > windowMs) continue;
    const dir = draftDir(e.path);
    if (!dir || covered(dir)) continue;
    const d = out.get(dir) ?? { id: `${DRAFT_PREFIX}${dir}`, dir, files: 0, lastTs: 0, paths: new Set<string>() };
    d.paths.add(e.path); d.files = d.paths.size; d.lastTs = Math.max(d.lastTs, e.ts);
    out.set(dir, d);
  }
  return [...out.values()].map((d) => ({ id: d.id, dir: d.dir, files: d.files, lastTs: d.lastTs })).sort((a, b) => b.lastTs - a.lastTs).slice(0, 8);
}

/** The map plus one dashed, unscanned block per draft, so a component an agent is creating shows up before any scan. */
export function withDrafts(graph: TwinGraph, drafts: readonly DraftBlock[]): TwinGraph {
  if (!drafts.length) return graph;
  const nodes = drafts.map((d): TwinGraph["nodes"][number] => ({
    id: d.id, level: 0, kind: "package", label: d.dir.split("/").pop() ?? d.dir,
    summary: `New: an agent is creating ${d.dir}/ (${d.files} file${d.files === 1 ? "" : "s"} so far). Not scanned yet.`,
    state: "unknown", score: 0.5, spark: [], reasons: ["Draft: appears from a live agent session, not from a scan"],
    evidence: [], criticality: 1, provisional: true,
  }));
  return { ...graph, nodes: [...graph.nodes, ...nodes] };
}

export function draftMarks(drafts: readonly DraftBlock[], windowMs: number, now = Date.now()): Map<string, OverlayMark> {
  return new Map(drafts.map((d) => [d.id, { verdict: "working" as const, age: (now - d.lastTs) / windowMs }]));
}
