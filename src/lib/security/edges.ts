import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";
import { findingsUnder, mapFindings } from "./map";
import type { Finding, FindingSet, Severity } from "./types";

/**
 * L3: how secure is each CONNECTION on the map. Pure and rule-based: every rating comes from the listed factors below, and
 * each factor carries its own plain-English reason, so a rating can always be audited ("why is this red?"). It reads only what
 * the map and the last security scan already contain; a missing edge or a missing scan means "unknown", never "safe".
 *
 * Like attack paths, it is evidence for ordering and attention. It never changes a finding's severity or the safety score.
 */
export type EdgeLevel = "high" | "medium" | "low" | "unknown";
export type Boundary = "internet" | "third-party" | "data" | "pipeline" | "build" | "internal";

export interface EdgeFactor { id: string; text: string; weight: number }
export interface EdgeRisk {
  edgeId: string;
  level: EdgeLevel;
  /** 0..100, higher is riskier; only for ordering and the meter */
  score: number;
  boundary: Boundary;
  factors: EdgeFactor[];
  /** false when the rating rests on structure alone (no scan yet, or the link is new and uncommitted) */
  complete: boolean;
}

/** The rule book, shown to the reader as the legend: nothing in a rating is hidden from it. */
export const EDGE_RULES: { id: string; weight: string; text: string }[] = [
  { id: "exposed", weight: "+15", text: "The calling block has public endpoints, so an outsider can reach this link." },
  { id: "unauth", weight: "+30", text: "Some of those endpoints accept writes with no authentication check in sight." },
  { id: "pipeline", weight: "+35", text: "A pipeline an outsider can trigger (a fork's pull request, an issue title) runs this link with the repository's secrets." },
  { id: "third-party", weight: "+10", text: "The link leaves your system for a third-party service." },
  { id: "data", weight: "+10", text: "The link reaches stored data, a queue or an environment." },
  { id: "secret", weight: "+20", text: "A secret is committed in code at either end of the link." },
  { id: "findings", weight: "+3 to +30", text: "Security findings at either end, by worst severity (the far end counts half)." },
  { id: "supply", weight: "+10", text: "A build-time dependency link whose package has a known-vulnerable dependency." },
  { id: "new", weight: "0", text: "A link that is new and not committed is unreviewed: scored on structure only until the next scan." },
];

const SEV_WEIGHT: Record<Severity, number> = { critical: 30, high: 20, medium: 10, low: 3, info: 0 };
const RISKY_PIPELINE_RULES = new Set(["GHA/pwn-request", "GHA/script-injection"]);
const WEB = new Set<TwinEdge["kind"]>(["calls", "reads", "publishes", "http", "rpc", "event", "writes", "auth"]);
const PIPELINE = new Set<TwinEdge["kind"]>(["triggers", "deploys_to"]);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export const levelOf = (score: number): EdgeLevel => (score >= 45 ? "high" : score >= 20 ? "medium" : "low");

export function scoreEdges(graph: TwinGraph, set: Pick<FindingSet, "findings" | "exposure"> | null): Map<string, EdgeRisk> {
  const findings: Finding[] = set?.findings ?? [];
  const home = mapFindings(graph, findings);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const kids = new Map<string, string[]>();
  for (const n of graph.nodes) if (n.parentId) (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)!).push(n.id);
  const below = (id: string): TwinNode[] => {
    const out: TwinNode[] = [];
    for (const stack = [...(kids.get(id) ?? [])]; stack.length; ) { const c = stack.pop()!; const n = byId.get(c); if (n) { out.push(n); stack.push(...(kids.get(c) ?? [])); } }
    return out;
  };
  const unauth = new Set(set?.exposure?.unauthenticatedWrites ?? []);
  const riskyPipelines = new Set(findings.filter((f) => RISKY_PIPELINE_RULES.has(f.ruleId)).map((f) => home.get(f.id)).filter((x): x is string => !!x));
  const underCache = new Map<string, Finding[]>();
  const under = (id: string) => underCache.get(id) ?? (underCache.set(id, findingsUnder(graph, findings, home, id)), underCache.get(id)!);

  const out = new Map<string, EdgeRisk>();
  for (const e of graph.edges) {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const factors: EdgeFactor[] = [];
    const add = (id: string, text: string, weight: number) => factors.push({ id, text, weight });

    let boundary: Boundary = "internal";
    if (b.kind === "external") boundary = "third-party";
    else if (b.kind === "datastore" || b.kind === "queue" || b.kind === "env") boundary = "data";
    if (PIPELINE.has(e.kind)) boundary = "pipeline"; else if (e.kind === "depends_on") boundary = "build";

    if (WEB.has(e.kind)) {
      const eps = [a, ...below(a.id)].filter((n) => n.kind === "endpoint" && !n.label.startsWith("PAGE "));
      if (eps.length) {
        boundary = boundary === "internal" ? "internet" : boundary;
        add("exposed", `${a.label} has ${plural(eps.length, "public endpoint")}: an outsider can reach this link.`, 15);
        const bad = eps.filter((n) => n.evidence.some((ev) => unauth.has(ev.path))).length;
        if (bad) add("unauth", `${plural(bad, "endpoint")} accept${bad === 1 ? "s" : ""} writes with no authentication check in sight.`, 30);
      }
    }
    if (PIPELINE.has(e.kind) && [a, ...below(a.id)].some((n) => riskyPipelines.has(n.id))) add("pipeline", `${a.label} can be triggered from outside and runs with the repository's secrets.`, 35);
    if (b.kind === "external") add("third-party", `Data leaves your system for ${b.label}.`, 10);
    else if (boundary === "data") add("data", `Reaches ${b.label}, which holds stored data or messages.`, 10);

    const fa = under(a.id), fb = under(b.id);
    const secrets = [...fa, ...fb].filter((f) => f.category === "secret");
    if (secrets.length) add("secret", `${plural(secrets.length, "committed secret")} at ${a.label} or ${b.label}.`, 20);
    const worstOf = (list: Finding[]) => list.reduce<Finding | null>((w, f) => (!w || SEV_WEIGHT[f.severity] > SEV_WEIGHT[w.severity] ? f : w), null);
    const wa = worstOf(fa.filter((f) => f.category !== "secret")), wb = worstOf(fb.filter((f) => f.category !== "secret"));
    const fw = Math.max(wa ? SEV_WEIGHT[wa.severity] : 0, wb ? Math.round(SEV_WEIGHT[wb.severity] / 2) : 0);
    if (fw > 0) {
      const w = wa && SEV_WEIGHT[wa.severity] >= (wb ? SEV_WEIGHT[wb.severity] / 2 : 0) ? { f: wa, at: a } : { f: wb!, at: b };
      add("findings", `${w.at.label} has a ${w.f.severity} finding: ${w.f.title}.`, fw);
    }
    if (e.kind === "depends_on" && fb.some((f) => f.category === "dependency")) add("supply", `${b.label} has a known-vulnerable dependency that ${a.label} builds on.`, 10);

    const provisional = !!(e.provisional || a.provisional || b.provisional);
    if (provisional) add("new", "New and not committed: unreviewed, scored on structure only until the next scan.", 0);

    const complete = !!set && !provisional;
    const score = Math.min(100, factors.reduce((s, f) => s + f.weight, 0));
    const scoring = factors.filter((f) => f.weight > 0);
    out.set(e.id, { edgeId: e.id, level: !complete && score < 20 ? "unknown" : levelOf(score) /* low on incomplete evidence is "unknown", never "safe" */, score, boundary, complete, factors: scoring.length || !complete ? factors : [{ id: "clear", text: "Nothing wrong found on or around this link, and it does not cross an exposed boundary.", weight: 0 }] });
  }
  return out;
}

/** Highest-risk first; ties by id so the order is stable. */
export const riskiest = (risks: Map<string, EdgeRisk>, n = 5) => [...risks.values()].filter((r) => r.score > 0).sort((a, b) => b.score - a.score || a.edgeId.localeCompare(b.edgeId)).slice(0, n);
