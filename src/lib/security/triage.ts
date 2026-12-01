import type { TwinGraph } from "@/lib/graph/types";
import { triage } from "../triage/engine";
import { mapFindings, rank } from "./map";
import { attackPaths, type AttackPath } from "./paths";
import type { Finding, FindingSet } from "./types";

export interface TriageRow { finding: Finding; score: number; reasons: string[] }
/** `path` is the same `AttackPath` `attackPaths()` already returns, so a caller can feed it straight to `pathHighlight()` */
export interface TriageChain { key: string; path: AttackPath; rows: TriageRow[]; score: number }
export interface SecurityTriage { chains: TriageChain[]; ungrouped: TriageRow[] }

/**
 * Why a finding's triage score is what it is. Every reason cites a field already on the finding or the path: this
 * never introduces a claim the underlying verdict/path computation did not already make. Severity, confidence and
 * verdict are already folded into `rank()` (X4-X7); this only ADDS the two things `rank()` does not look at yet:
 * whether the chain reaches a crown jewel, and whether the health engine would notice.
 */
const ON_CHAIN_BONUS = 5;
const CROWN_BONUS = 15;
const MISSED_BONUS = 10;

function scoreFinding(f: Finding, onChain: boolean): { score: number; reasons: string[] } {
  let score = rank(f);
  const reasons: string[] = [];
  if (f.simulation?.verdict === "confirmed") { reasons.push(`confirmed by simulation: ${f.simulation.summary}`); if (f.simulation.reaches.length) score += CROWN_BONUS; }
  else if (f.simulation?.verdict === "mitigated") reasons.push(`looks mitigated by existing code: ${f.simulation.summary}`);
  else if (f.simulation?.verdict === "unreachable" || f.simulation?.verdict === "not-reproduced") reasons.push(`simulation could not reproduce this: ${f.simulation.summary}`);
  if (f.category === "detection-gap") { score += MISSED_BONUS; reasons.push(f.reason); }
  if (onChain) { score += ON_CHAIN_BONUS; reasons.push("on a path from a public entry point to something worth protecting"); }
  if (!reasons.length) reasons.push(f.reason);
  return { score, reasons };
}

/**
 * One ranked list of findings, grouped into chains (a chain is `attackPaths()`'s own notion of a route from a
 * public entry to a crown jewel). A finding on more than one path is grouped under its highest-risk path; nothing
 * here changes `priority()`/`rank()`/the safety score, it only reorders and explains.
 */
export function securityTriage(graph: TwinGraph, set: FindingSet): SecurityTriage {
  const home = mapFindings(graph, set.findings);
  const paths = attackPaths(graph, set.findings, home, set.exposure);

  const bestPathFor = new Map<string, AttackPath>();
  for (const p of paths) for (const id of p.findings) {
    const current = bestPathFor.get(id);
    if (!current || p.risk > current.risk) bestPathFor.set(id, p);
  }

  const result = triage({
    items: set.findings,
    id: (f) => f.id,
    score: (f) => scoreFinding(f, bestPathFor.has(f.id)),
    groupKey: (f) => bestPathFor.get(f.id)?.id,
  });

  const pathById = new Map(paths.map((p) => [p.id, p]));
  const chains: TriageChain[] = result.chains.map((c) => ({
    key: c.key, path: pathById.get(c.key)!, score: c.score,
    rows: c.items.map((s) => ({ finding: s.item, score: s.score, reasons: s.reasons })),
  }));
  const ungrouped: TriageRow[] = result.ranked.filter((s) => !bestPathFor.has(s.id)).map((s) => ({ finding: s.item, score: s.score, reasons: s.reasons }));

  return { chains, ungrouped };
}
