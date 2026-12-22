import type { TwinGraph } from "@/lib/graph/types";
import type { ObservedLink } from "@/lib/flows/observed";
import type { LinkDecision } from "./decisions";
import type { Workspace } from "./types";

/**
 * Links BETWEEN applications of a workspace. Each is found, never assumed, and says how we know:
 *  - code: an HTTP call in one application's repository to a hostname that is another application's declared address
 *  - runtime: traces show a service of one application calling another application's address
 *  - declared: a person states it in .twin/workspace.yml
 * Detected links wait for a person to confirm or reject them, and the decision (with who and when) is remembered.
 *
 * Not detected yet: shared packages, shared stores or topics, CI links, event contracts. A silent list would claim there are none.
 */
export type LinkKind = "http" | "event" | "data" | "ci" | "other";
export type LinkSource = "code" | "runtime" | "declared";
export interface LinkEvidence { repo: string; path?: string; lines?: string; note: string }
export interface CrossLink {
  id: string;
  from: string;
  to: string;
  kind: LinkKind;
  label: string;
  sources: LinkSource[];
  confidence: "high" | "medium" | "low";
  /** every piece of evidence is a guess, not a clear signal */
  inferred: boolean;
  evidence: LinkEvidence[];
  /** runtime only: calls seen in the window, and when the last one was */
  calls?: number;
  lastSeen?: number;
  status: "detected" | "confirmed" | "rejected" | "declared";
  decidedBy?: string;
  decidedAt?: number;
  /** a person changed the label */
  edited?: boolean;
}

/** What detection may read about one repository. The caller passes ONLY repositories the viewer can read. */
export interface RepoData { repo: string; graph?: TwinGraph; observed?: ObservedLink[] }

const MAX_EVIDENCE = 6;
const rank = { low: 0, medium: 1, high: 2 } as const;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const hostOf = (url: string): string | null => { try { return new URL(url).hostname.toLowerCase(); } catch { return null; } };

export function detectLinks(ws: Workspace, data: RepoData[], decisions: Record<string, LinkDecision> = {}): CrossLink[] {
  const appOfRepo = new Map<string, string>();
  for (const a of ws.apps) for (const r of a.repos) appOfRepo.set(r.toLowerCase(), a.id);
  // hostname -> the application that declares it as an address
  const hosts: { host: string; app: string }[] = [];
  for (const a of ws.apps) for (const e of a.environments) { const h = e.url && hostOf(e.url); if (h && h !== "localhost") hosts.push({ host: h, app: a.id }); }
  const owner = (h: string) => hosts.find((x) => h === x.host || h.endsWith(`.${x.host}`))?.app;

  const found = new Map<string, CrossLink>();
  const add = (from: string, to: string, kind: LinkKind, label: string, source: LinkSource, confidence: CrossLink["confidence"], inferred: boolean, ev: LinkEvidence[], extra: Partial<CrossLink> = {}) => {
    if (from === to) return;
    const id = `${from}>${to}:${kind}`;
    const cur = found.get(id);
    if (!cur) { found.set(id, { id, from, to, kind, label, sources: [source], confidence, inferred, evidence: ev.slice(0, MAX_EVIDENCE), status: source === "declared" ? "declared" : "detected", ...extra }); return; }
    if (!cur.sources.includes(source)) cur.sources.push(source);
    if (rank[confidence] > rank[cur.confidence]) cur.confidence = confidence;
    cur.inferred = cur.inferred && inferred;
    cur.evidence = [...cur.evidence, ...ev].slice(0, MAX_EVIDENCE);
    if (source === "declared") { cur.status = "declared"; cur.label = label; }
    if (extra.calls) { cur.calls = (cur.calls ?? 0) + extra.calls; cur.lastSeen = Math.max(cur.lastSeen ?? 0, extra.lastSeen ?? 0); }
  };

  for (const d of data) {
    const from = appOfRepo.get(d.repo.toLowerCase());
    if (!from) continue;
    // code: a call to a hostname that is another application's address
    const g = d.graph;
    if (g) {
      const byId = new Map(g.nodes.map((n) => [n.id, n]));
      for (const e of g.edges) {
        for (const p of e.parts ?? [{ from: e.from, to: e.to, kind: e.kind, evidence: e.evidence, inferred: e.inferred }]) {
          if (p.kind !== "http" && p.kind !== "rpc" && p.kind !== "calls") continue;
          const t = byId.get(p.to);
          const host = t?.kind === "external" ? t.label.toLowerCase().trim() : "";
          if (!HOST.test(host)) continue;
          const to = owner(host);
          if (!to) continue;
          add(from, to, "http", "HTTP", "code", p.inferred ? "medium" : "high", !!p.inferred, (p.evidence ?? []).slice(0, 3).map((x) => ({ repo: d.repo, path: x.path, lines: x.lines, note: `calls ${host}` })));
        }
      }
    }
    // runtime: traces show one of this application's services calling another application's address
    for (const o of d.observed ?? []) {
      if (o.kind !== "peer") continue;
      const host = o.target.toLowerCase();
      const to = HOST.test(host) ? owner(host) : undefined;
      if (!to) continue;
      add(from, to, "http", "HTTP", "runtime", "high", false, [{ repo: d.repo, note: `Seen in traces: ${o.service} called ${host}` }], { calls: Math.round(o.requests), lastSeen: o.lastTs });
    }
  }
  // declared by a person
  for (const l of ws.links ?? []) add(l.from, l.to, l.kind, l.label ?? "declared link", "declared", "high", false, [{ repo: "", note: "Declared in .twin/workspace.yml" }]);

  return [...found.values()].map((l) => {
    const d = decisions[l.id];
    // a declared link is the file's word; to remove or change it, edit the file
    if (!d || l.status === "declared") return l;
    return { ...l, status: d.status, decidedBy: d.by, decidedAt: d.at, label: d.label ?? l.label, edited: !!d.label || undefined };
  }).sort((a, b) => a.id.localeCompare(b.id));
}
