import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { signalsAt } from "./at";
import { applyHealth } from "./engine";
import { findIncident, sampleFrames } from "./incident";
import type { DeploySignal, RuntimeBucket, SignalSet } from "./signals";

/**
 * T1 (docs/PROMPTS-TELEMETRY.md): the test that was never written. `signalsAt`/`sampleFrames`/`findIncident` were
 * built to generalise over whatever is stored, regardless of source - this proves it against a real, mixed-vendor
 * incident: a bad Vercel deploy (not a RuntimeBucket at all - a DeploySignal, a different signal kind entirely)
 * that then shows up as Sentry error counts, then OTel error rate, as the failure spreads downstream. If replay
 * silently dropped or misattributed a source, the reconstructed propagation order here would be wrong or incomplete.
 */
const NOW = Date.parse("2026-11-02T09:00:00Z");
const STEP = 5 * 60_000;
const H = 3_600_000;
const node = (id: string, label: string): TwinNode => ({ id, level: 0, kind: "service", label, summary: "", state: "unknown", score: 0.5, spark: [0.5, 0.5], reasons: [], evidence: [{ path: "x" }], criticality: 2 });

// web (OTel) -> api (OTel) -> pay (Sentry) -> env:production (Vercel deploys, not a RuntimeBucket at all)
const graph: TwinGraph = {
  repo: "a/b", deploys: [],
  nodes: [node("web", "Web"), node("api", "API"), node("pay", "Payments"), node("env:production", "Production"), node("other", "Other")],
  edges: [["web", "api"], ["api", "pay"], ["pay", "env:production"]].map(([f, t], i) => ({ id: `e${i}`, from: f, to: t, kind: "calls" as const, throughput: 0.5, errorRate: 0 })),
};

const t0 = NOW - 5 * H; // the bad deploy ships here
const win = (fromMin: number, toMin: number) => (ts: number) => ts >= t0 + fromMin * 60_000 && ts < t0 + toMin * 60_000;

/** OTel-shaped: requests + errors + p95, exactly what the real otlp connector produces */
function otlpFeed(key: string, bad: (ts: number) => Partial<RuntimeBucket> | null): RuntimeBucket[] {
  const out: RuntimeBucket[] = [];
  for (let ts = NOW - 48 * H, i = 0; ts <= NOW; ts += STEP, i++) out.push({ source: "otlp", key, ts, errors: 0.3 + (i % 3) * 0.1, requests: 100, p95Ms: 40 + (i % 4), ...(bad(ts) ?? {}) });
  return out;
}
/** Sentry-shaped: error counts only, no request volume or latency at all - exactly what the real sentry connector produces */
function sentryFeed(key: string, bad: (ts: number) => Partial<RuntimeBucket> | null): RuntimeBucket[] {
  const out: RuntimeBucket[] = [];
  for (let ts = NOW - 48 * H, i = 0; ts <= NOW; ts += STEP, i++) out.push({ source: "sentry", key, ts, errors: 2 + (i % 2), ...(bad(ts) ?? {}) });
  return out;
}

function scenario(): SignalSet {
  // several healthy deploys before the incident, so a single bad one (and its single fix) does not by itself keep
  // the recent success RATE below envHealth's "degraded" threshold once the fix has shipped
  const deploys: DeploySignal[] = [
    { id: -3, environment: "production", sha: "d".repeat(40), state: "success", createdAt: new Date(t0 - 4 * H).toISOString(), url: "https://vercel.com/d-3" },
    { id: -2, environment: "production", sha: "e".repeat(40), state: "success", createdAt: new Date(t0 - 3 * H).toISOString(), url: "https://vercel.com/d-2" },
    { id: -1, environment: "production", sha: "f".repeat(40), state: "success", createdAt: new Date(t0 - 2 * H).toISOString(), url: "https://vercel.com/d-1" },
    { id: 1, environment: "production", sha: "a".repeat(40), state: "success", createdAt: new Date(t0 - H).toISOString(), url: "https://vercel.com/d1" },
    { id: 2, environment: "production", sha: "b".repeat(40), state: "failure", createdAt: new Date(t0).toISOString(), url: "https://vercel.com/d2" },
    { id: 3, environment: "production", sha: "c".repeat(40), state: "success", createdAt: new Date(t0 + 65 * 60_000).toISOString(), url: "https://vercel.com/d3" },
  ];
  return {
    repo: "a/b", defaultBranch: "main", fetchedAt: NOW, runs: [], deploys,
    mappings: { "otlp:web": "web", "otlp:api": "api", "sentry:pay": "pay" },
    runtime: [
      ...otlpFeed("web", (ts) => (win(30, 75)(ts) ? { errors: 8 } : null)),
      ...otlpFeed("api", (ts) => (win(20, 70)(ts) ? { errors: 9 } : null)),
      ...sentryFeed("pay", (ts) => (win(10, 65)(ts) ? { errors: 20 } : null)),
    ],
  };
}

describe("replay across real multi-source telemetry (Vercel deploy + Sentry errors + OTel error rate)", () => {
  const signals = scenario();
  const frames = sampleFrames(graph, signals, { to: NOW, hours: 48, stepMs: STEP });
  const inc = findIncident(graph, frames)!;

  it("finds the incident and that it recovered after the next successful deploy", () => {
    expect(inc).toBeTruthy();
    expect(inc.startTs).toBeGreaterThanOrEqual(t0);
    expect(inc.startTs).toBeLessThanOrEqual(t0 + 15 * 60_000);
    expect(inc.endTs).toBeGreaterThan(t0 + 60 * 60_000);
    expect(inc.endTs).toBeLessThan(t0 + 90 * 60_000);
  });

  it("patient zero is the bad DEPLOY (Vercel), a different signal kind entirely from the OTel/Sentry buckets that follow it", () => {
    expect(inc.first.nodeId).toBe("env:production");
    expect(inc.first.reason).toMatch(/deploy failed/i);
  });

  it("the propagation order is correct across all three real sources, mixed: deploy -> Sentry -> OTel -> OTel", () => {
    expect(inc.sequence.map((s) => s.nodeId)).toEqual(["env:production", "pay", "api", "web"]);
    expect(inc.path.map((s) => s.nodeId)).toEqual(["env:production", "pay", "api", "web"]);
  });

  it("a mid-incident replay snapshot shows exactly the nodes that had failed by then, no more and no fewer", () => {
    const mid = t0 + 25 * 60_000; // deploy + pay + api have failed; web has not yet
    const g = applyHealth(graph, signalsAt(signals, mid), mid);
    const state = (id: string) => g.nodes.find((n) => n.id === id)!.state;
    expect(state("env:production")).toMatch(/failing|degraded/);
    expect(state("pay")).toMatch(/failing|degraded/);
    expect(state("api")).toMatch(/failing|degraded/);
    expect(state("web")).toBe("nominal");
  });

  it("replaying the exact same window twice reconstructs the identical incident: replay is deterministic, not just directionally right", () => {
    const again = findIncident(graph, sampleFrames(graph, scenario(), { to: NOW, hours: 48, stepMs: STEP }));
    expect(again).toEqual(inc);
  });

  it("is a pure view: signalsAt never mutates what it reads, even across deploys and two different runtime-bucket sources", () => {
    const snap = JSON.stringify(signals);
    signalsAt(signals, t0 + 25 * 60_000);
    expect(JSON.stringify(signals)).toBe(snap);
  });
});
