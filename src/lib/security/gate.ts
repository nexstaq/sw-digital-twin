import type { IncrementalResult } from "./incremental";
import { SEVERITY_RANK, type Severity } from "./types";

/**
 * A maintainer-configurable policy, per repository, for whether an agent-authored PR (Z0) should post a FAILING
 * check instead of a merely informational one (Y2) when something serious enough shows up. This never blocks a
 * merge by itself: GitHub only blocks a merge for a check a maintainer has marked "required" in their own branch
 * protection settings, which this app cannot set from a webhook. It only ever decides what the check SAYS.
 */
export interface GatePolicy {
  enabled: boolean;
  /** only a new finding at or above this severity can trigger the gate */
  minSeverity: Severity;
  /** trigger: a new finding reaches a crown jewel via an attack chain (Y0) that was not there before */
  crownPath: boolean;
  /** trigger: a new detection-gap finding (X7) - the health engine would not notice it */
  undetectedPrivileged: boolean;
}

export const DEFAULT_GATE_POLICY: GatePolicy = { enabled: false, minSeverity: "high", crownPath: true, undetectedPrivileged: true };

export interface GateVerdict {
  blocked: boolean;
  /** which new finding triggered it, and why, in one sentence - empty when not blocked */
  reason?: string;
}

/** A human's explicit say-so past the gate for one PR's exact head sha; a later push (a new sha) needs a fresh one. */
export interface GateOverride {
  sha: string;
  approvedBy: string;
  approvedAt: number;
  reason?: string;
}

/**
 * Only ever evaluated for an agent-authored PR (Z0); a human-authored one is never gated. Pure, so the webhook route,
 * tests and any future UI preview can all call it the same way. The first qualifying finding wins: one reason is
 * enough to act on, and a second does not change what the maintainer needs to do.
 */
export function evaluateGate(policy: GatePolicy, isAgentAuthored: boolean, result: IncrementalResult): GateVerdict {
  if (!policy.enabled || !isAgentAuthored) return { blocked: false };
  const chainedIds = new Set(result.triage.chains.flatMap((c) => c.rows.map((r) => r.finding.id)));
  for (const f of result.newOrChanged) {
    if (SEVERITY_RANK[f.severity] < SEVERITY_RANK[policy.minSeverity]) continue;
    if (policy.crownPath && chainedIds.has(f.id)) return { blocked: true, reason: `${f.title} is now reachable from a public entry point to something worth protecting` };
    if (policy.undetectedPrivileged && f.category === "detection-gap") return { blocked: true, reason: `${f.title}: ${f.reason}` };
  }
  return { blocked: false };
}
