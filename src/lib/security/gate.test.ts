import { describe, expect, it } from "vitest";
import { finding, shopGraph } from "@/lib/sim/range/fixtures";
import { DEFAULT_GATE_POLICY, evaluateGate, type GatePolicy } from "./gate";
import { securityTriage } from "./triage";
import type { Finding, FindingSet } from "./types";
import type { IncrementalResult } from "./incremental";

const REPO = "acme/shop";
const graph = shopGraph();

function result(newOrChanged: Finding[]): IncrementalResult {
  const set: FindingSet = { repo: REPO, sha: "s1", scannedAt: 1, stats: { files: 1, packages: 1, lockfiles: 1 }, warnings: [], findings: newOrChanged };
  return { repo: REPO, sha: "s1", changedFiles: [], affectedNodes: [], newOrChanged, fixed: [], set, triage: securityTriage(graph, set) };
}

const policy = (over: Partial<GatePolicy> = {}): GatePolicy => ({ ...DEFAULT_GATE_POLICY, enabled: true, ...over });

describe("evaluateGate", () => {
  it("never blocks when the policy is off, however severe the finding", () => {
    const f = finding("f1", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "critical" });
    expect(evaluateGate(policy({ enabled: false }), true, result([f]))).toEqual({ blocked: false });
  });
  it("never blocks a human-authored PR, however severe the finding", () => {
    const f = finding("f1", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "critical" });
    expect(evaluateGate(policy(), false, result([f]))).toEqual({ blocked: false });
  });
  it("blocks an agent PR that puts a new finding on a path to a crown jewel, at or above the minimum severity", () => {
    const f = finding("f1", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "high" }); // on shopGraph's path to db:main
    const r = evaluateGate(policy({ minSeverity: "high" }), true, result([f]));
    expect(r.blocked).toBe(true);
  });
  it("names the finding and why, in the reason", () => {
    const f = finding("f1", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "high", title: "TITLE-CANARY" });
    const r = evaluateGate(policy(), true, result([f]));
    expect(r.reason).toContain("TITLE-CANARY");
  });
  it("never blocks on a finding below the configured minimum severity", () => {
    const f = finding("f1", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "medium" });
    expect(evaluateGate(policy({ minSeverity: "high" }), true, result([f]))).toEqual({ blocked: false });
  });
  it("never blocks on a finding with no path to a crown jewel, even if severe", () => {
    const f = finding("f1", "CODE/weak-hash", "code", "nowhere/orphan.ts", { severity: "critical" });
    expect(evaluateGate(policy(), true, result([f]))).toEqual({ blocked: false });
  });
  it("blocks on a new detection-gap finding when that trigger is on", () => {
    const f = finding("f1", "SIM/no-coverage", "detection-gap", "api/src/orders.ts", { severity: "high", reason: "REASON-CANARY" });
    const r = evaluateGate(policy({ crownPath: false, undetectedPrivileged: true }), true, result([f]));
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain("REASON-CANARY");
  });
  it("each trigger can be switched off independently", () => {
    const crown = finding("f1", "CODE/sql-injection", "code", "api/src/orders.ts", { severity: "high" });
    expect(evaluateGate(policy({ crownPath: false }), true, result([crown]))).toEqual({ blocked: false });
    const gap = finding("f2", "SIM/no-coverage", "detection-gap", "api/src/orders.ts", { severity: "high" });
    expect(evaluateGate(policy({ crownPath: false, undetectedPrivileged: false }), true, result([gap]))).toEqual({ blocked: false });
  });
  it("never blocks when there is nothing new", () => {
    expect(evaluateGate(policy(), true, result([]))).toEqual({ blocked: false });
  });
});
