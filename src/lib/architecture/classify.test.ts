import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { annotate, classify, laneLayout, LAYER_ORDER } from "./classify";

const n = (o: Partial<TwinNode> & Pick<TwinNode, "id" | "kind" | "label">): TwinNode => ({
  level: 0, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o,
});

describe("classify", () => {
  it("places clear signals without flagging them as inferred", () => {
    expect(classify(n({ id: "wf:ci", kind: "job", label: "CI" }))).toMatchObject({ role: "pipeline", layer: "delivery", inferred: false });
    expect(classify(n({ id: "ds:postgresql", kind: "datastore", label: "PostgreSQL" }))).toMatchObject({ role: "datastore", layer: "data", boundary: "internal", inferred: false });
    expect(classify(n({ id: "ds:redis", kind: "datastore", label: "Redis" })).role).toBe("cache");
    expect(classify(n({ id: "q", kind: "queue", label: "Kafka" })).role).toBe("queue");
    expect(classify(n({ id: "r", kind: "endpoint", label: "POST /api/orders" }))).toMatchObject({ role: "api", layer: "services", boundary: "public" });
    expect(classify(n({ id: "p", kind: "endpoint", label: "PAGE /pricing" })).role).toBe("client");
  });
  it("splits external services into identity, observability and plain external", () => {
    expect(classify(n({ id: "e1", kind: "external", label: "Clerk" })).role).toBe("identity");
    expect(classify(n({ id: "e2", kind: "external", label: "Sentry" })).role).toBe("observability");
    expect(classify(n({ id: "e3", kind: "external", label: "Stripe" }))).toMatchObject({ role: "external", boundary: "third-party" });
  });
  it("flags name-only guesses as inferred, with a reason", () => {
    const p = classify(n({ id: "pkg:apps/mobile", kind: "package", label: "mobile", evidence: [{ path: "apps/mobile/package.json" }] }));
    expect(p).toMatchObject({ role: "client", inferred: true });
    expect(p.reason).toMatch(/named like/i);
    expect(classify(n({ id: "pkg:x", kind: "package", label: "thing" })).role).toBe("unclassified");
  });
  it("does not call a service a worker just because its folder is named jobs-board", () => {
    expect(classify(n({ id: "s", kind: "service", label: "orders-api", evidence: [{ path: "services/orders/package.json" }] })).role).toBe("service");
  });
});

describe("annotate", () => {
  const g: TwinGraph = {
    repo: "a/b", deploys: [], edges: [],
    nodes: [
      n({ id: "pkg:web", kind: "service", label: "web" }),
      n({ id: "pkg:web/x", kind: "package", label: "thing", level: 1, parentId: "pkg:web" }),
      n({ id: "ds:pg", kind: "datastore", label: "PostgreSQL", role: "cache" }),
    ],
  };
  const out = annotate(g);
  it("adds role, layer and boundary, and never changes state, score or edges", () => {
    expect(out.nodes[0]).toMatchObject({ role: "service", layer: "services", boundary: "internal" });
    expect(out.nodes.map((x) => [x.state, x.score])).toEqual(g.nodes.map((x) => [x.state, x.score]));
    expect(out.edges).toBe(g.edges);
  });
  it("lets an unclassified child take its parent's lane, flagged as inferred", () => {
    expect(out.nodes[1]).toMatchObject({ role: "service", inferred: true });
    expect(out.nodes[1].roleReason).toMatch(/Inside web/);
  });
  it("never overwrites a role that is already set", () => { expect(out.nodes[2].role).toBe("cache"); });
  it("old graphs without the fields still parse", async () => {
    const { GraphSchema } = await import("@/lib/graph/schemas");
    expect(GraphSchema.safeParse(g).success).toBe(true);
  });
});

describe("infrastructure by name", () => {
  it("files deployment and container definitions under infrastructure, flagged as inferred", () => {
    expect(classify(n({ id: "a", kind: "service", label: "Vercel project" }))).toMatchObject({ role: "infra", inferred: true });
    expect(classify(n({ id: "b", kind: "service", label: "Container image (e2e/fixture)" })).role).toBe("infra");
  });
});

describe("laneLayout", () => {
  it("wraps a crowded lane into sub-columns and keeps later lanes clear of it", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, layer: "clients" as const }));
    const { pos } = laneLayout([...many, { id: "d", layer: "data" as const }], { w: 100, h: 50 }, { x: 10, y: 5 }, 4);
    expect(pos.get("c0")).toEqual({ x: 0, y: 0 });
    expect(pos.get("c4")).toEqual({ x: 124, y: 0 });
    expect(pos.get("c9")!.x).toBe(248);
    expect(pos.get("d")!.x).toBeGreaterThan(pos.get("c9")!.x + 100);
  });
  it("puts one column per used layer in the fixed order, stacking tiles within a layer", () => {
    const { pos, lanes } = laneLayout([{ id: "a", layer: "data" }, { id: "b", layer: "clients" }, { id: "c", layer: "data" }], { w: 100, h: 50 }, { x: 10, y: 5 });
    expect(lanes.map((l) => l.layer)).toEqual(LAYER_ORDER.filter((l) => l === "clients" || l === "data"));
    expect(pos.get("b")).toEqual({ x: 0, y: 0 });
    expect(pos.get("a")).toEqual({ x: 110, y: 0 });
    expect(pos.get("c")).toEqual({ x: 110, y: 55 });
  });
});
