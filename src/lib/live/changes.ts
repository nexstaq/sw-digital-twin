import { ancestry } from "@/lib/graph/nav";
import type { TwinGraph } from "@/lib/graph/types";
import { nodeFor } from "@/lib/security/map";
import type { FileChange } from "./files";
import { whereLabel } from "./narrate";
import { isDraftId, type LiveEvent } from "./events";

/**
 * L2: "what is changing", as a short list of plain-English entries and a per-block summary, so a change a few levels
 * down is visible (and one click away) from anywhere. Pure: events + the map being shown in, entries out.
 *  added  = a provisional block (uncommitted: a ghost from the working tree, or a draft folder)
 *  linked = a provisional link
 *  edited = a block an agent wrote to inside the window that is NOT itself new
 */
export interface ChangeEntry {
  id: string;
  kind: "added" | "edited" | "linked";
  /** what to say: a block's name, or "A → B" for a link */
  label: string;
  /** the block to fly to */
  nodeId: string;
  agent?: string;
  /** 0 when no recent write could be tied to it (still uncommitted, so still listed, just last) */
  ts: number;
  /** distinct files written (edited entries) */
  files?: number;
  /** the link itself (linked entries), so its security rating can be shown */
  edgeId?: string;
}

/** What a block should say about the changes at or below it. */
export interface NodeChange {
  /** names of new blocks somewhere inside */
  added: string[];
  /** blocks inside that were edited */
  edited: number;
  /** new links inside */
  links: number;
  /** files written to this very block, when it is not new */
  selfFiles?: number;
  /** where those files are: "src/lib/live" or "src/lib/live +2" */
  where?: string;
}

const isWrite = (e: LiveEvent) => e.kind === "tool" && (e.op === "write" || e.op === "edit") && !!e.path;
const MAX = 40;

export function changeFeed(events: readonly LiveEvent[], graph: TwinGraph, windowMs: number, now = Date.now()): ChangeEntry[] {
  const writes = events.filter(isWrite);
  const latest = (pred: (path: string) => boolean) => writes.filter((e) => pred(e.path!)).reduce<LiveEvent | undefined>((a, e) => (!a || e.ts > a.ts ? e : a), undefined);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out: ChangeEntry[] = [];
  const tsOf = new Map<string, { ts: number; agent?: string }>();

  for (const n of graph.nodes) {
    if (!n.provisional) continue;
    const ev = isDraftId(n.id)
      ? latest((p) => p.startsWith(`${n.id.slice("draft:".length)}/`))
      : latest((p) => n.evidence.some((x) => x.path === p));
    const meta = { ts: ev?.ts ?? 0, agent: ev?.agent };
    tsOf.set(n.id, meta);
    out.push({ id: `added:${n.id}`, kind: "added", label: n.label, nodeId: n.id, ...meta });
  }

  for (const e of graph.edges) {
    if (!e.provisional) continue;
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const anchor = b.provisional ? b : a.provisional ? a : a;
    const meta = tsOf.get(a.provisional ? a.id : b.id) ?? { ts: 0 };
    out.push({ id: `linked:${e.id}`, kind: "linked", label: `${a.label} → ${b.label}`, nodeId: anchor.id, edgeId: e.id, ...meta });
  }

  const edited = new Map<string, { files: Set<string>; ts: number; agent?: string }>();
  for (const e of writes) {
    if (now - e.ts > windowMs || now - e.ts < 0) continue;
    const id = nodeFor(graph, { path: e.path! });
    const node = id ? byId.get(id) : undefined;
    if (!node || node.provisional) continue;
    const cur = edited.get(node.id) ?? { files: new Set<string>(), ts: 0 };
    cur.files.add(e.path!);
    if (e.ts >= cur.ts) { cur.ts = e.ts; cur.agent = e.agent; }
    edited.set(node.id, cur);
  }
  for (const [id, v] of edited) out.push({ id: `edited:${id}`, kind: "edited", label: byId.get(id)!.label, nodeId: id, agent: v.agent, ts: v.ts, files: v.files.size });

  return out.sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id)).slice(0, MAX);
}

/** Per block: what changed at or below it. Only blocks with something to say get an entry. */
export function changeSummary(feed: readonly ChangeEntry[], graph: TwinGraph, files: readonly FileChange[] = []): Map<string, NodeChange> {
  const m = new Map<string, NodeChange>();
  const get = (id: string) => { let c = m.get(id); if (!c) m.set(id, (c = { added: [], edited: 0, links: 0 })); return c; };
  for (const e of feed) {
    for (const a of ancestry(graph, e.nodeId)) {
      const c = get(a);
      if (e.kind === "added" && !c.added.includes(e.label)) c.added.push(e.label);
      else if (e.kind === "edited") c.edited++;
      else if (e.kind === "linked") c.links++;
    }
    if (e.kind === "edited") { const c = get(e.nodeId); c.selfFiles = e.files; c.where = whereLabel(files.filter((f) => f.nodeId === e.nodeId)); }
  }
  return m;
}

/** The click-to-jump target: the zoom path that opens the block's parent, and the block to select. Same shape the GO / NO-GO banner uses. */
export function jumpTarget(graph: TwinGraph, nodeId: string): { path: string[]; select: string } | null {
  if (!graph.nodes.some((n) => n.id === nodeId)) return null;
  return { path: ancestry(graph, nodeId), select: nodeId };
}
