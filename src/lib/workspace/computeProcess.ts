import { persist } from "@/lib/persist";
import type { Block } from "@/lib/shapes/blocks";
import type { Verdict } from "@/lib/shapes/compare";
import { applyDecisions, pairHandoffs, pathMatches, type HandoffCheck, type Unmatched } from "@/lib/shapes/pair";
import type { StoredContracts } from "@/lib/shapes/stored";
import type { WorkspaceView } from "./assemble";
import type { CrossLink } from "./links";
import type { Process } from "./process";

/**
 * The processes of a workspace as one viewer may see them: each declared step placed against what the scans found in its repository, and
 * each declared handoff checked against the handoffs actually found between those repositories. Evidence comes only from repositories
 * the viewer can read; a step in one they cannot is shown as hidden, with nothing about what is in it.
 */
export type StepStatus = "found" | "repo-only" | "not-found" | "restricted" | "not-scanned" | "manual" | "outside";
export interface StepView { id: string; name: string; repo?: string; app?: string; block?: string; kind: Process["steps"][number]["kind"]; status: StepStatus; matched?: string; note?: string; /** shown on the box instead of the status (used when the process is drawn from what was found) */ summary?: string }
/** found: the code shows it. declared: stated but nothing in the code shows it. broken: a step it needs is not there. hidden / unchecked: could not be checked */
export type HandoffStatus = "found" | "declared" | "broken" | "hidden" | "unchecked";
export interface ProcessHandoffView {
  from: string; to: string; kind: Process["handoffs"][number]["kind"]; label?: string; carries?: string;
  status: HandoffStatus;
  /** the handoffs (see `handoffs`) that connect these two steps */
  checks: string[];
  verdict?: Verdict;
  /** traces show the two applications calling each other (app level; not tied to this one handoff) */
  seenInTraces?: { calls: number; lastSeen: number };
  note?: string;
}
export interface ProcessViewData { id: string; name: string; /** no process is declared; this is drawn from the handoffs found */ detected?: boolean; steps: StepView[]; handoffs: ProcessHandoffView[] }
export interface ProcessPayload {
  name: string;
  home: string;
  processes: ProcessViewData[];
  handoffs: HandoffCheck[];
  unmatched: Unmatched[];
  problems: string[];
  repos: { repo: string; status: "ok" | "restricted" | "not-scanned" | "no-shapes" | "error"; sha?: string; scannedAt?: number; /** tracing libraries package.json names; undefined when unknown */ otel?: string[] }[];
  notes: string[];
}

const ORDER: Verdict[] = ["match", "compatible", "unknown", "mismatch"];
const worst = (vs: Verdict[]): Verdict => vs.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "match" as Verdict);
const MAX_UNMATCHED = 100;

/** does a step's `block:` text name this block? "POST /api/orders/{id}", "queue:orders", "event:x", or the block's own name */
export function blockMatches(spec: string, b: Block): boolean {
  const s = spec.trim();
  const http = /^([A-Za-z]+)\s+(\/\S*)$/.exec(s);
  if (http) { const m = /^http:(\S+) (.*)$/.exec(b.key); return !!m && m[1] === http[1].toUpperCase() && pathMatches(m[2], http[2]); }
  if (/^(queue|event):/.test(s)) return b.key === s;
  return b.name.toLowerCase() === s.toLowerCase();
}

const slug = (repo: string) => repo.split("/")[1]?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "repo";

interface Loaded { env: Env; repos: ProcessPayload["repos"]; notes: string[]; handoffs: HandoffCheck[]; unmatched: Unmatched[]; contracts: Map<string, StoredContracts | null> }

/** everything computed from what this viewer may read: stored contracts, the handoffs found between repositories, and their reviews */
async function load(view: WorkspaceView, home: string, links: CrossLink[]): Promise<Loaded> {
  const store = persist();
  const appOf = new Map<string, string>();
  const statusOf = new Map<string, string>();
  for (const a of view.apps) for (const r of a.repos) { appOf.set(r.repo, a.id); statusOf.set(r.repo, r.status); }

  // only repositories the viewer can read contribute anything
  const readable = [...new Set(view.apps.flatMap((a) => a.repos).filter((r) => r.status === "ok").map((r) => r.repo))];
  const contracts = new Map<string, StoredContracts | null>();
  await Promise.all(readable.map(async (r) => { contracts.set(r, await store.getContracts(r).catch(() => null)); }));

  const repos: ProcessPayload["repos"] = [...new Set(view.apps.flatMap((a) => a.repos).map((r) => r.repo))].map((repo) => {
    const st = statusOf.get(repo);
    if (st === "restricted") return { repo, status: "restricted" as const };
    if (st !== "ok") return { repo, status: st === "not-scanned" ? ("not-scanned" as const) : ("error" as const) };
    const c = contracts.get(repo);
    return c ? { repo, status: "ok" as const, sha: c.sha, scannedAt: c.createdAt, ...(c.tracing ? { otel: c.tracing.otel } : {}) } : { repo, status: "no-shapes" as const };
  });
  const notes: string[] = [];
  if (repos.some((r) => r.status === "no-shapes")) notes.push("Some repositories were scanned before data shapes were read. Scan them again to include them.");

  const withData = readable.filter((r) => contracts.get(r));
  const { handoffs: found, unmatched } = pairHandoffs(withData.map((repo) => ({ repo, blocks: contracts.get(repo)!.blocks })));
  const decisions = Object.fromEntries(Object.entries(await store.getLinkDecisions(home)).filter(([id]) => id.startsWith("shape:")));
  const handoffs = applyDecisions(found, decisions);
  return { env: { appOf, statusOf, contracts, handoffs, links }, repos, notes, handoffs, unmatched, contracts };
}

export async function computeProcess(view: WorkspaceView, home: string, links: CrossLink[]): Promise<ProcessPayload> {
  const l = await load(view, home, links);
  const home_ = l.contracts.get(home);
  const processes: ProcessViewData[] = (home_?.processes ?? []).map((p) => viewProcess(p, l.env));
  if (!processes.length) { const d = detectedProcess(l.handoffs); if (d) processes.push(d); }
  return { name: view.name, home, processes, handoffs: l.handoffs, unmatched: l.unmatched.slice(0, MAX_UNMATCHED), problems: home_?.problems ?? [], repos: l.repos, notes: l.notes };
}

/** a process being drafted in the workbench, placed against what this viewer may read; nothing is stored */
export async function previewProcess(view: WorkspaceView, home: string, links: CrossLink[], draft: Process): Promise<{ process: ProcessViewData; handoffs: HandoffCheck[] }> {
  const l = await load(view, home, links);
  const process = viewProcess(draft, l.env);
  const used = new Set(process.handoffs.flatMap((h) => h.checks));
  return { process, handoffs: l.handoffs.filter((h) => used.has(h.id)) };
}

export interface Candidate { spec: string; name: string; kind: Block["kind"]; where: string }
/** the blocks a step could point at, per repository the viewer can read, and the processes already declared in the home repository */
export async function candidatesFor(view: WorkspaceView, home: string): Promise<{ repos: { repo: string; app: string; blocks: Candidate[] }[]; declared: Process[] }> {
  const store = persist();
  const out: { repo: string; app: string; blocks: Candidate[] }[] = [];
  for (const a of view.apps) for (const r of a.repos) {
    if (r.status !== "ok" || out.some((o) => o.repo === r.repo)) continue;
    const c = await store.getContracts(r.repo).catch(() => null);
    const blocks = (c?.blocks ?? []).slice(0, 400).map((b): Candidate => {
      const http = /^http:(\S+) (.*)$/.exec(b.key);
      return { spec: http ? `${http[1]} ${http[2]}` : b.key, name: b.name, kind: b.kind, where: `${b.path}:${b.lines}` };
    });
    // a route and its callers share a key; list each key once
    out.push({ repo: r.repo, app: a.id, blocks: blocks.filter((b, i) => blocks.findIndex((x) => x.spec === b.spec && x.kind === b.kind) === i) });
  }
  return { repos: out, declared: (await store.getContracts(home).catch(() => null))?.processes ?? [] };
}

interface Env { appOf: Map<string, string>; statusOf: Map<string, string>; contracts: Map<string, StoredContracts | null>; handoffs: HandoffCheck[]; links: CrossLink[] }

function viewProcess(p: Process, env: Env): ProcessViewData {
  const steps: StepView[] = p.steps.map((s) => {
    const base: StepView = { id: s.id, name: s.name, repo: s.repo, app: s.repo ? env.appOf.get(s.repo) : undefined, block: s.block, kind: s.kind, status: "found" };
    if (!s.repo) return { ...base, status: "manual", note: s.kind === "manual" ? "Done by a person; nothing to check in code." : "No repository named." };
    const st = env.statusOf.get(s.repo);
    if (st === undefined) return { ...base, status: "outside", note: "This repository is not part of the workspace." };
    if (st === "restricted") return { ...base, status: "restricted", note: "You cannot see this repository." };
    if (st !== "ok") return { ...base, status: "not-scanned", note: "This repository has not been scanned yet." };
    const c = env.contracts.get(s.repo);
    if (!c) return { ...base, status: "not-scanned", note: "Scanned before data shapes were read; scan it again." };
    if (!s.block) return { ...base, status: "repo-only" };
    const hit = c.blocks.find((b) => blockMatches(s.block!, b));
    return hit ? { ...base, status: "found", matched: `${hit.path}:${hit.lines}` } : { ...base, status: "not-found", note: `No block matching "${s.block}" was found in ${s.repo}.` };
  });
  const byId = new Map(steps.map((s) => [s.id, s]));

  const hs: ProcessHandoffView[] = p.handoffs.map((h) => {
    const a = byId.get(h.from)!, b = byId.get(h.to)!;
    const out: ProcessHandoffView = { from: h.from, to: h.to, kind: h.kind, label: h.label, carries: h.carries, status: "declared", checks: [] };
    if (a.status === "restricted" || b.status === "restricted") return { ...out, status: "hidden", note: "One end is in a repository you cannot see." };
    if (a.status === "not-found" || b.status === "not-found") return { ...out, status: "broken", note: [a, b].filter((x) => x.status === "not-found").map((x) => x.note).join(" ") };
    if (a.status === "not-scanned" || b.status === "not-scanned" || a.status === "outside" || b.status === "outside") return { ...out, status: "unchecked", note: "A repository at one end has not been scanned for data shapes." };
    if (a.status === "manual" || b.status === "manual" || h.kind === "manual") return { ...out, status: "declared", note: "A person is involved, so there is nothing to check in code." };

    const wanted = h.kind === "http" ? "http" : h.kind === "queue" ? "queue" : "event";
    const matches = env.handoffs.filter((x) => x.from.repo === a.repo && x.to.repo === b.repo && x.kind === wanted
      && (!b.block || blockKeyMatches(b.block, x.key)) && (!a.block || x.kind === "http" || blockKeyMatches(a.block, x.key)));
    const link = a.app && b.app && a.app !== b.app ? env.links.find((l) => l.from === a.app && l.to === b.app && l.sources.includes("runtime")) : undefined;
    const seen = link?.calls ? { calls: link.calls, lastSeen: link.lastSeen ?? 0 } : undefined;
    if (!matches.length) return { ...out, status: "declared", ...(seen ? { seenInTraces: seen } : {}), note: "Nothing in the code of these repositories shows this handoff." };
    return { ...out, status: "found", checks: matches.map((m) => m.id), verdict: worst(matches.map((m) => m.verdict)), ...(seen ? { seenInTraces: seen } : {}) };
  });
  return { id: p.id, name: p.name, steps, handoffs: hs };
}

function blockKeyMatches(spec: string, key: string): boolean {
  const http = /^([A-Za-z]+)\s+(\/\S*)$/.exec(spec.trim());
  if (http) { const m = /^http:(\S+) (.*)$/.exec(key); return !!m && m[1] === http[1].toUpperCase() && pathMatches(m[2], http[2]); }
  return key === spec.trim();
}

/**
 * no process declared: one step per repository that takes part in a found handoff, one arrow per pair of DIFFERENT repositories and kind.
 * Handoffs inside one repository (a page calling its own route) are not arrows; they are counted on the step and listed on the page.
 */
function detectedProcess(handoffs: HandoffCheck[]): ProcessViewData | null {
  if (!handoffs.length) return null;
  const repos = [...new Set(handoffs.flatMap((h) => [h.from.repo, h.to.repo]))].slice(0, 12);
  const idOf = new Map<string, string>();
  const used = new Set<string>();
  for (const r of repos) { let id = slug(r), n = 2; while (used.has(id)) id = `${slug(r)}-${n++}`; used.add(id); idOf.set(r, id); }
  const inside = new Map<string, number>();
  for (const h of handoffs) if (h.from.repo === h.to.repo) inside.set(h.from.repo, (inside.get(h.from.repo) ?? 0) + 1);
  const steps: StepView[] = repos.map((r) => ({ id: idOf.get(r)!, name: r, repo: r, kind: "http", status: "repo-only", ...(inside.get(r) ? { summary: `${inside.get(r)} ${inside.get(r) === 1 ? "handoff" : "handoffs"} inside this repository` } : {}) }));
  const groups = new Map<string, HandoffCheck[]>();
  for (const h of handoffs) { if (h.from.repo === h.to.repo || !idOf.has(h.from.repo) || !idOf.has(h.to.repo)) continue; const k = `${h.from.repo}>${h.to.repo}:${h.kind}`; groups.set(k, [...(groups.get(k) ?? []), h]); }
  const hs: ProcessHandoffView[] = [...groups.values()].map((g) => ({
    from: idOf.get(g[0].from.repo)!, to: idOf.get(g[0].to.repo)!, kind: g[0].kind, label: `${g.length} ${g.length === 1 ? "handoff" : "handoffs"}`,
    status: "found", checks: g.map((x) => x.id), verdict: worst(g.map((x) => x.verdict)),
  }));
  return { id: "detected", name: hs.length ? "Handoffs found between repositories" : "Handoffs found inside this repository", detected: true, steps, handoffs: hs };
}
