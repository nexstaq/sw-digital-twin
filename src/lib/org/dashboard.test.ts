import { describe, expect, it } from "vitest";
import type { RepoCard } from "@/lib/auth/github";
import type { TriageEvent } from "@/lib/security/activity";
import type { GateOverride } from "@/lib/security/gate";
import type { Finding, FindingSet } from "@/lib/security/types";
import { buildOrgDashboard, summarizeRepo } from "./dashboard";

const card = (over: Partial<RepoCard> = {}): RepoCard => ({ fullName: "acme/shop", private: true, canPush: true, owner: "acme", ...over });

const finding = (severity: "critical" | "high" | "low" = "high"): Finding =>
  ({ id: "f1", ruleId: "CODE/x", category: "code", severity, title: "t", path: "x.ts", reason: "r", fix: "f", cwe: [], confidence: "high", detail: {} } as unknown as Finding);

const set = (over: Partial<FindingSet> = {}): FindingSet => ({ repo: "acme/shop", sha: "a".repeat(40), scannedAt: 1, stats: { files: 1, packages: 1, lockfiles: 1 }, warnings: [], findings: [], ...over });

const event = (over: Partial<TriageEvent> = {}): TriageEvent =>
  ({ id: "e1", ts: 0, kind: "push", sha: "a".repeat(40), headline: "h", newIds: [], fixedIds: [], affectedNodes: [], ...over });

describe("summarizeRepo", () => {
  it("a never-scanned repo: not scanned, no trend, no activity", () => {
    const s = summarizeRepo({ repo: card(), set: null, events: [], overrides: {}, now: 1000, windowMs: 500 });
    expect(s).toMatchObject({ scanned: false, scoreTrend: "unknown", recentAgentCommits: 0, pendingGate: 0 });
  });

  it("scored from the current findings, same as the Security page's own posture", () => {
    const s = summarizeRepo({ repo: card(), set: set({ findings: [finding("critical")] }), events: [], overrides: {}, now: 1000, windowMs: 500 });
    expect(s.scanned).toBe(true);
    expect(s.grade).toBe("D"); // one critical caps the grade at D/F regardless of score, same as posture()
  });

  it("trend direction compares the earliest and latest kept score, and is unknown with fewer than two points", () => {
    const up = summarizeRepo({ repo: card(), set: set({ trend: [{ sha: "a", scannedAt: 1, score: 50, total: 1, counts: {} as never }, { sha: "b", scannedAt: 2, score: 80, total: 0, counts: {} as never }] }), events: [], overrides: {}, now: 1000, windowMs: 500 });
    expect(up.scoreTrend).toBe("up");
    const down = summarizeRepo({ repo: card(), set: set({ trend: [{ sha: "a", scannedAt: 1, score: 80, total: 0, counts: {} as never }, { sha: "b", scannedAt: 2, score: 50, total: 1, counts: {} as never }] }), events: [], overrides: {}, now: 1000, windowMs: 500 });
    expect(down.scoreTrend).toBe("down");
    const one = summarizeRepo({ repo: card(), set: set({ trend: [{ sha: "a", scannedAt: 1, score: 80, total: 0, counts: {} as never }] }), events: [], overrides: {}, now: 1000, windowMs: 500 });
    expect(one.scoreTrend).toBe("unknown");
  });

  it("counts only agent-tagged events inside the trailing window", () => {
    const s = summarizeRepo({
      repo: card(), set: null,
      events: [event({ ts: 900, agent: { tool: "copilot", confidence: "high" } as never }), event({ ts: 400, agent: { tool: "copilot", confidence: "high" } as never }), event({ ts: 950 })],
      overrides: {}, now: 1000, windowMs: 200,
    });
    expect(s.recentAgentCommits).toBe(1);
  });

  it("a blocked PR already overridden does not count as pending", () => {
    const blocked = (pr: number) => event({ prNumber: pr, gate: { blocked: true, reason: "x" } });
    const overridden: Record<string, GateOverride> = { "2": { sha: "a".repeat(40), approvedBy: "alice", approvedAt: 1 } };
    const s = summarizeRepo({ repo: card(), set: null, events: [blocked(1), blocked(2)], overrides: overridden, now: 1000, windowMs: 500 });
    expect(s.pendingGate).toBe(1);
  });

  it("a push event (no prNumber) is never counted as a pending gate, even if gate.blocked is somehow set", () => {
    const s = summarizeRepo({ repo: card(), set: null, events: [event({ gate: { blocked: true, reason: "x" } })], overrides: {}, now: 1000, windowMs: 500 });
    expect(s.pendingGate).toBe(0);
  });
});

describe("buildOrgDashboard", () => {
  it("sorts repos alphabetically regardless of input order", () => {
    const d = buildOrgDashboard("acme", [
      summarizeRepo({ repo: card({ fullName: "acme/zeta" }), set: null, events: [], overrides: {}, now: 1, windowMs: 1 }),
      summarizeRepo({ repo: card({ fullName: "acme/alpha" }), set: null, events: [], overrides: {}, now: 1, windowMs: 1 }),
    ], 123);
    expect(d.repos.map((r) => r.repo)).toEqual(["acme/alpha", "acme/zeta"]);
    expect(d.generatedAt).toBe(123);
  });
});
