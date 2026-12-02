import type { RepoCard } from "@/lib/auth/github";
import type { TriageEvent } from "@/lib/security/activity";
import type { GateOverride } from "@/lib/security/gate";
import { posture } from "@/lib/security/map";
import type { FindingSet } from "@/lib/security/types";

export interface RepoSummary {
  repo: string;
  private: boolean;
  canPush: boolean;
  scanned: boolean;
  score: number;
  grade: string;
  /**
   * Direction of the existing safety score over time (reuses the Health trend infrastructure, not a second
   * time-series store): "unknown" until two scans exist to compare. Doubles as the crown-jewel-exposure signal
   * this app already tracks, since a critical finding reaching one caps the grade regardless of anything else.
   */
  scoreTrend: "up" | "down" | "flat" | "unknown";
  /** agent-authored commits/PRs (Z0) seen in the trailing window */
  recentAgentCommits: number;
  /** agent-authored PRs the security gate (Z1) blocked and that have not since been overridden */
  pendingGate: number;
}

export interface OrgDashboard { org: string; repos: RepoSummary[]; generatedAt: number }

/** Pure: everything this repo's card needs, already fetched. No I/O here. */
export function summarizeRepo(input: {
  repo: RepoCard;
  set: FindingSet | null;
  events: TriageEvent[];
  overrides: Record<string, GateOverride>;
  now: number;
  windowMs: number;
}): RepoSummary {
  const p = input.set ? posture(input.set.findings, true) : posture([], false);
  const trend = input.set?.trend ?? [];
  const first = trend[0]?.score;
  const last = trend.at(-1)?.score;
  const scoreTrend: RepoSummary["scoreTrend"] =
    first === undefined || last === undefined || trend.length < 2 ? "unknown" : last > first ? "up" : last < first ? "down" : "flat";
  const recentAgentCommits = input.events.filter((e) => e.agent && input.now - e.ts <= input.windowMs).length;
  const pendingGate = input.events.filter((e) => e.gate?.blocked && e.prNumber !== undefined && !input.overrides[String(e.prNumber)]).length;
  return {
    repo: input.repo.fullName, private: input.repo.private, canPush: input.repo.canPush, scanned: !!input.set,
    score: p.score, grade: p.grade, scoreTrend, recentAgentCommits, pendingGate,
  };
}

/** Pure: assembles the finished dashboard from already-summarized repos, alphabetically so the order never shuffles. */
export function buildOrgDashboard(org: string, repos: RepoSummary[], now = Date.now()): OrgDashboard {
  return { org, repos: [...repos].sort((a, b) => a.repo.localeCompare(b.repo)), generatedAt: now };
}
