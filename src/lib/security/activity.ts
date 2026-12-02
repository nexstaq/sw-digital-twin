import type { AgentMatch } from "@/lib/github/agent";
import type { GateVerdict } from "./gate";
import type { IncrementalResult } from "./incremental";

/** The most recent events kept per repo (newest last): a live feed, not an audit trail, so a count cap is enough. */
export const MAX_EVENTS = 200;

/**
 * One line of the Triage dashboard's live feed. Carries only ids (never a finding's text or a secret): the page
 * resolves `newIds`/`fixedIds` against the triage data it already has loaded, so this never drifts out of sync
 * with what the ranked list is actually showing.
 */
export interface TriageEvent {
  id: string;
  ts: number;
  kind: "push" | "pull_request";
  sha: string;
  prNumber?: number;
  headline: string;
  newIds: string[];
  fixedIds: string[];
  /** map node ids this scan's blast radius touched (Y1's own `affectedNodes`), for the live map overlay (Z4) */
  affectedNodes: string[];
  /** who (if anyone) looks like the author, per src/lib/github/agent.ts (Z0). Absent means no agent signal was found. */
  agent?: AgentMatch;
  /**
   * The security gate's verdict (Z1), only ever set for an agent-authored PR with the gate turned on. Whether it has
   * since been overridden is deliberately NOT stored here (this log is append-only): a viewer cross-references
   * `prNumber`+`sha` against `Persist.getGateOverrides` at render time instead, the same way an agent tag is
   * cross-referenced against a finding id.
   */
  gate?: { blocked: boolean; reason: string };
  /** Z5: set only for a direct agent-token submission (never a GitHub webhook), so the feed can label where it came from */
  source?: "agent-webhook";
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function headlineFor(result: IncrementalResult): string {
  const parts: string[] = [];
  if (result.newOrChanged.length) parts.push(plural(result.newOrChanged.length, "new finding"));
  if (result.fixed.length) parts.push(`${plural(result.fixed.length, "finding")} fixed`);
  return parts.length ? parts.join(", ") : "No new findings";
}

/** Builds the feed entry for one incremental scan. Pure: the caller decides when and whether to persist it. */
export function buildTriageEvent(ctx: { kind: "push" | "pull_request"; prNumber?: number; agent?: AgentMatch | null; gate?: GateVerdict | null; source?: "agent-webhook" }, result: IncrementalResult, now = Date.now()): TriageEvent {
  return {
    id: `${result.sha}:${ctx.kind}:${now}`, ts: now, kind: ctx.kind, sha: result.sha, prNumber: ctx.prNumber,
    headline: headlineFor(result), newIds: result.newOrChanged.map((f) => f.id), fixedIds: result.fixed, affectedNodes: result.affectedNodes,
    ...(ctx.agent ? { agent: ctx.agent } : {}),
    ...(ctx.gate?.blocked ? { gate: { blocked: true, reason: ctx.gate.reason ?? "" } } : {}),
    ...(ctx.source ? { source: ctx.source } : {}),
  };
}

/** Appends `event`, dropping the oldest once there are more than `MAX_EVENTS`. Pure, so the Persist adapters share one rule. */
export function appendEvent(existing: TriageEvent[], event: TriageEvent): TriageEvent[] {
  return [...existing, event].slice(-MAX_EVENTS);
}
