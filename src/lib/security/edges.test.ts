import { describe, expect, it } from "vitest";
import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";
import { scoreEdges, levelOf, riskiest } from "./edges";
import type { Finding } from "./types";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: `${id}/x.ts` }], criticality: 2, ...o });
const edge = (from: string, to: string, kind: TwinEdge["kind"] = "calls", o: Partial<TwinEdge> = {}): TwinEdge => ({ id: `${from}>${to}`, from, to, kind, throughput: 0.3, errorRate: 0, ...o });
const finding = (o: Partial<Finding> & { path: string }): Finding => ({ id: `f-${o.path}-${o.ruleId ?? "r"}`, ruleId: "X/rule", category: "code", severity: "medium", title: "A problem", confidence: "high", detail: {}, ...o } as unknown as Finding);

const graph = (extra: TwinNode[] = [], edges: TwinEdge[] = [edge("api", "db"), edge("api", "stripe")]): TwinGraph => ({
  repo: "o/r", deploys: [],
  nodes: [
    node("api"),
    node("api/ep", { level: 1, parentId: "api", kind: "endpoint", label: "POST /orders", evidence: [{ path: "src/orders.ts" }] }),
    node("db", { kind: "datastore", label: "Postgres" }),
    node("stripe", { kind: "external", label: "Stripe" }),
    ...extra,
  ],
  edges,
});

describe("scoreEdges", () => {
  it("rates an exposed link to stored data, with no auth check, as high, and says why in plain words", () => {
    const r = scoreEdges(graph(), { findings: [], exposure: { endpointFiles: 1, unauthenticatedWrites: ["src/orders.ts"], middlewareAuth: false } });
    const e = r.get("api>db")!;
    expect(e.level).toBe("high");
    expect(e.boundary).toBe("data");
    expect(e.factors.map((f) => f.id)).toEqual(["exposed", "unauth", "data"]);
    expect(e.factors.find((f) => f.id === "unauth")!.text).toContain("no authentication check");
  });
  it("an exposed link with authentication in place is medium, and a link to a third party says data leaves the system", () => {
    const r = scoreEdges(graph(), { findings: [], exposure: { endpointFiles: 1, unauthenticatedWrites: [], middlewareAuth: true } });
    expect(r.get("api>db")!.level).toBe("medium");
    expect(r.get("api>stripe")!.factors.map((f) => f.id)).toContain("third-party");
  });
  it("never reads a missing scan as safe: no scan and no structural reason is unknown", () => {
    const g = graph([], [edge("db", "stripe")]);
    expect(scoreEdges(g, null).get("db>stripe")!.level).not.toBe("low");
    const internal = graph([node("lib")], [edge("api", "lib")]);
    expect(scoreEdges(internal, null).get("api>lib")!.level).toBe("unknown");
    expect(scoreEdges(internal, { findings: [] }).get("api>lib")!.level).toBe("low");
  });
  it("counts findings at either end, and a committed secret", () => {
    const g = graph();
    const r = scoreEdges(g, { findings: [finding({ path: "api/x.ts", severity: "high", title: "SQL built from input" }), finding({ path: "stripe/x.ts", category: "secret", ruleId: "secret/key" })] });
    const e = r.get("api>stripe")!;
    expect(e.factors.map((f) => f.id)).toEqual(expect.arrayContaining(["secret", "findings", "third-party"]));
    expect(e.level).toBe("high");
  });
  it("a new, uncommitted link is scored on structure and flagged unreviewed (incomplete), never as clean", () => {
    const g = graph([], [edge("api", "stripe", "calls", { provisional: true })]);
    const e = scoreEdges(g, { findings: [] }).get("api>stripe")!;
    expect(e.complete).toBe(false);
    expect(e.factors.some((f) => f.id === "new")).toBe(true);
    expect(e.factors.some((f) => f.id === "clear")).toBe(false);
  });
  it("a pipeline an outsider can trigger makes its deploy link high", () => {
    const g: TwinGraph = { repo: "o/r", deploys: [], nodes: [node("wf", { kind: "job" }), node("prod", { kind: "env", label: "production" })], edges: [edge("wf", "prod", "deploys_to")] };
    const r = scoreEdges(g, { findings: [finding({ path: "wf/x.ts", ruleId: "GHA/pwn-request", severity: "high" })] });
    expect(r.get("wf>prod")!.level).toBe("high");
    expect(r.get("wf>prod")!.boundary).toBe("pipeline");
  });
  it("levelOf and riskiest are stable", () => {
    expect([levelOf(0), levelOf(20), levelOf(45)]).toEqual(["low", "medium", "high"]);
    const r = scoreEdges(graph(), { findings: [], exposure: { endpointFiles: 1, unauthenticatedWrites: ["src/orders.ts"], middlewareAuth: false } });
    expect(riskiest(r, 1)[0].edgeId).toBe("api>db");
  });
});
