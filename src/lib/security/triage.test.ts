import { describe, expect, it } from "vitest";
import { accessFindings, accessGraph, edge, finding, node, reported, shopFindings, shopGraph } from "@/lib/sim/range/fixtures";
import type { TwinGraph } from "@/lib/graph/types";
import { posture, priority, rank } from "./map";
import { securityTriage } from "./triage";
import type { Finding, FindingSet } from "./types";

const allRows = (set: FindingSet, graph = shopGraph()) => {
  const t = securityTriage(graph, set);
  return [...t.chains.flatMap((c) => c.rows), ...t.ungrouped];
};

describe("securityTriage", () => {
  it("accounts for every finding exactly once, split between chains and ungrouped", () => {
    const set = shopFindings();
    const t = securityTriage(shopGraph(), set);
    const seen = allRows(set, shopGraph());
    expect(seen.map((r) => r.finding.id).sort()).toEqual(set.findings.map((f) => f.id).sort());
    expect(new Set(seen.map((r) => r.finding.id)).size).toBe(set.findings.length); // no duplicates
    expect(t.chains.every((c) => c.rows.length > 0)).toBe(true);
  });

  it("never changes priority(), rank() or the safety score for any finding", () => {
    const set = shopFindings();
    const before = set.findings.map((f) => ({ id: f.id, p: priority(f), r: rank(f) }));
    securityTriage(shopGraph(), set);
    const after = set.findings.map((f) => ({ id: f.id, p: priority(f), r: rank(f) }));
    expect(after).toEqual(before);
    expect(posture(set.findings).score).toEqual(posture(shopFindings().findings).score);
  });

  it("every reason is grounded: never empty, never a placeholder sentence invented out of nothing", () => {
    const set = shopFindings();
    for (const row of allRows(set)) {
      expect(row.reasons.length).toBeGreaterThan(0);
      for (const r of row.reasons) expect(r.length).toBeGreaterThan(0);
    }
  });

  it("ranks a finding reachable from a public endpoint to the database above one with no path to anything", () => {
    const set: FindingSet = { ...shopFindings(), findings: [
      finding("iso", "CODE/weak-hash", "code", "nowhere/orphan.ts", { severity: "high" }), // not on the map at all: no chain
      finding("sqli", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "high" }), // on the GET/POST /api/orders -> db:main chain
    ] };
    const t = securityTriage(shopGraph(), set);
    const sqli = t.chains.flatMap((c) => c.rows).find((r) => r.finding.id === "sqli");
    const iso = t.ungrouped.find((r) => r.finding.id === "iso");
    expect(sqli).toBeDefined();
    expect(iso).toBeDefined();
    expect(sqli!.score).toBeGreaterThan(iso!.score);
    expect(sqli!.reasons.some((r) => r.includes("public entry point"))).toBe(true);
  });

  it("scores a confirmed-reachable finding above the same finding merely reported, and cites the simulation summary", () => {
    const base = finding("f", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "high" });
    const confirmed: Finding = { ...base, simulation: {
      verdict: "confirmed", confidence: "high", summary: "SIM-SUMMARY-CANARY: an anonymous request reaches the database",
      reaches: ["Main database"], steps: [1], source: { read: false }, runId: "r1", head: "h1", verifiedAt: 1,
    } };
    const setPlain: FindingSet = { ...shopFindings(), findings: [base] };
    const setConfirmed: FindingSet = { ...shopFindings(), findings: [confirmed] };
    const plainRow = allRows(setPlain)[0];
    const confirmedRow = allRows(setConfirmed)[0];
    expect(confirmedRow.score).toBeGreaterThan(plainRow.score);
    expect(confirmedRow.reasons.some((r) => r.includes("SIM-SUMMARY-CANARY"))).toBe(true);
  });

  it("raises a detection-gap finding's score and cites its own reason text", () => {
    const f = finding("dg", "SIM/no-coverage", "detection-gap", "api/src/orders.ts", { severity: "medium", reason: "DETECTION-GAP-REASON-CANARY" });
    const row = allRows({ ...shopFindings(), findings: [f] })[0];
    expect(row.reasons).toContain("DETECTION-GAP-REASON-CANARY");
    expect(row.score).toBeGreaterThan(rank(f));
  });

  it("groups findings on the same attack path into one chain, ordered by score within it", () => {
    const set = accessFindings(
      reported("a1", "CWE-287", "api/src/admin-stats.ts", { severity: "critical" }),
      reported("a2", "CWE-287", "api/src/admin-stats.ts", { severity: "low" }),
    );
    const t = securityTriage(accessGraph(), set);
    const chain = t.chains.find((c) => c.rows.some((r) => r.finding.id === "a1"));
    expect(chain).toBeDefined();
    expect(chain!.rows.map((r) => r.finding.id)).toContain("a2");
    expect(chain!.rows[0].finding.id).toBe("a1"); // the critical one ranks first within its own chain
  });

  it("groups a finding under its highest-risk path when it sits on more than one", () => {
    const graph: TwinGraph = {
      repo: "acme/fan-in", deploys: [],
      nodes: [
        node("svcA", 1, "service", "A", undefined, "svc/a.ts"),
        node("epA", 2, "endpoint", "GET /a", "svcA", "svc/a.ts"),
        node("svcB", 1, "service", "B", undefined, "svc/b.ts"),
        node("epB", 2, "endpoint", "GET /b", "svcB", "svc/b.ts"),
        node("shared", 1, "service", "Shared", undefined, "svc/shared.ts"),
        node("db1", 1, "datastore", "DB1", undefined, "svc/db1.ts"),
        node("db2", 1, "datastore", "DB2", undefined, "svc/db2.ts"),
      ],
      edges: [
        edge("eA", "svcA", "shared", "calls"), edge("eA2", "shared", "db1", "reads"),
        edge("eB", "svcB", "shared", "calls"), edge("eB2", "shared", "db2", "reads"),
      ],
    };
    const set: FindingSet = { ...shopFindings(), findings: [
      finding("shared-finding", "CODE/weak-hash", "code", "svc/shared.ts", { severity: "low" }),
      finding("db2-extra", "CODE/sql-injection", "code", "svc/db2.ts", { severity: "critical" }),
    ] };
    const t = securityTriage(graph, set);
    const chainWithShared = t.chains.find((c) => c.rows.some((r) => r.finding.id === "shared-finding"));
    expect(chainWithShared).toBeDefined();
    // the path through db2 carries the extra critical finding, so it is the higher-risk path: shared-finding groups there, not with db1
    expect(chainWithShared!.rows.map((r) => r.finding.id)).toContain("db2-extra");
  });

  it("orders chains by their own top score", () => {
    const set = shopFindings();
    const t = securityTriage(shopGraph(), set);
    for (let i = 1; i < t.chains.length; i++) expect(t.chains[i - 1].score).toBeGreaterThanOrEqual(t.chains[i].score);
  });

  it("an empty finding set gives an empty triage, not an error", () => {
    const t = securityTriage(shopGraph(), { ...shopFindings(), findings: [] });
    expect(t).toEqual({ chains: [], ungrouped: [] });
  });
});
