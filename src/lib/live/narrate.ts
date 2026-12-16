import type { AgentRow } from "./events";
import type { FileChange } from "./files";

/** Plain-English helpers: where work is happening (folders), what is happening right now (one sentence), and tidy repeats. All pure. */

/** The folder a file lives in, at most `depth` segments deep ("src/lib/live/files.ts" -> "src/lib/live"); "(project root)" for top-level files. */
export function folderOf(path: string, depth = 3): string {
  const parts = path.split("/").slice(0, -1);
  return parts.length ? parts.slice(0, depth).join("/") : "(project root)";
}

export interface WorkArea { folder: string; files: FileChange[]; writes: number; created: number; agents: { agent: string; writes: number }[]; lastTs: number }

/** Files grouped by folder, busiest first: the "where is the work" view. */
export function workAreas(files: readonly FileChange[], depth = 3): WorkArea[] {
  const by = new Map<string, FileChange[]>();
  for (const f of files) by.set(folderOf(f.path, depth), [...(by.get(folderOf(f.path, depth)) ?? []), f]);
  return [...by].map(([folder, fs]) => {
    const agents = new Map<string, number>();
    for (const f of fs) for (const a of f.agents) agents.set(a.agent, (agents.get(a.agent) ?? 0) + a.writes);
    return {
      folder, files: fs,
      writes: fs.reduce((s, f) => s + f.writes, 0),
      created: fs.filter((f) => f.created).length,
      agents: [...agents].map(([agent, writes]) => ({ agent, writes })).sort((a, b) => b.writes - a.writes || a.agent.localeCompare(b.agent)),
      lastTs: Math.max(...fs.map((f) => f.lastTs)),
    };
  }).sort((a, b) => b.lastTs - a.lastTs || b.writes - a.writes || a.folder.localeCompare(b.folder));
}

/** "src/lib/live" or "src/lib/live +2": the folders a set of files sits in, most-edited first. */
export function whereLabel(files: readonly FileChange[]): string | undefined {
  if (!files.length) return undefined;
  const w = workAreas(files).sort((a, b) => b.writes - a.writes || a.folder.localeCompare(b.folder));
  return w.length > 1 ? `${w[0]!.folder} +${w.length - 1}` : w[0]!.folder;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** One sentence for what is happening right now, or null when nothing is. */
export function nowLine(roster: readonly AgentRow[]): string | null {
  const working = roster.filter((r) => r.state === "working");
  if (!working.length) return null;
  const parts = working.slice(0, 3).map((r) => {
    const where = r.lastPath ? folderOf(r.lastPath) : "";
    const what = r.lastTool === "run" || r.lastTool === "Bash" ? "running a command" : r.lastTool === "read" || r.lastTool === "Read" ? `reading${where ? ` in ${where}` : ""}` : `editing${where ? ` ${where}` : ""}`;
    return `${r.name} is ${what}`;
  });
  return parts.join(" · ") + (working.length > 3 ? ` · +${working.length - 3} more` : "");
}

export interface RosterGroup { name: string; purpose?: string; state: AgentRow["state"]; count: number; lastPath?: string; lastTool?: string; edits: number }
/** One row per (name, state): five finished "general-purpose" subagents read as one line, not five. Working and idle come first. */
export function groupRoster(rows: readonly AgentRow[]): RosterGroup[] {
  const order = { working: 0, idle: 1, done: 2 } as const;
  const m = new Map<string, RosterGroup>();
  for (const r of rows) {
    const k = `${r.name}\u0000${r.state}\u0000${r.purpose ?? ""}`;
    const cur = m.get(k);
    if (!cur) m.set(k, { name: r.name, ...(r.purpose ? { purpose: r.purpose } : {}), state: r.state, count: 1, lastPath: r.lastPath, lastTool: r.lastTool, edits: r.edits });
    else { cur.count++; cur.edits += r.edits; }
  }
  return [...m.values()].sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
}

/** Merge runs of the same operation ("ran a command" x7 -> one line with a count). Input newest first. */
export function collapseRuns<T extends { agent: string; verb: string; target: string }>(lines: readonly T[]): { line: T; count: number }[] {
  const out: { line: T; count: number }[] = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last && last.line.agent === l.agent && last.line.verb === l.verb && last.line.target === l.target) last.count++;
    else out.push({ line: l, count: 1 });
  }
  return out;
}
export const runsLabel = (verb: string, count: number) => (count > 1 && verb === "ran a command" ? `ran ${plural(count, "command")}` : count > 1 ? `${verb} ×${count}` : verb);
