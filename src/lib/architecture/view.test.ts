import { describe, expect, it } from "vitest";
import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";
import { displayEdges, visibleNodes } from "./view";

const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const g: TwinGraph = {
  repo: "a/b", deploys: [],
  nodes: [n("app"), n("cl:data", { kind: "datastore" }), n("ds:pg", { level: 1, parentId: "cl:data", kind: "datastore" }), n("ds:redis", { level: 1, parentId: "cl:data", kind: "datastore" }), n("cl:ci", { kind: "job" })],
  edges: [{
    id: "e0", from: "app", to: "cl:data", kind: "writes", throughput: 0.4, errorRate: 0, label: "writes",
    parts: [{ from: "app", to: "ds:pg", kind: "writes", label: "writes", evidence: [{ path: "src/db.ts", lines: "3" }] }, { from: "app", to: "ds:redis", kind: "writes" }],
  } as TwinEdge],
};

describe("visibleNodes", () => {
  it("opens the data and external groups at the top level, only in the Architecture lens", () => {
    expect(visibleNodes(g, null, true).map((x) => x.id).sort()).toEqual(["app", "cl:ci", "ds:pg", "ds:redis"]);
    expect(visibleNodes(g, null, false).map((x) => x.id).sort()).toEqual(["app", "cl:ci", "cl:data"]);
  });
  it("does not change deeper levels", () => { expect(visibleNodes(g, "cl:data", true).map((x) => x.id)).toEqual(["ds:pg", "ds:redis"]); });
});

describe("displayEdges", () => {
  it("draws a merged link as its exact parts when its end is inside an opened group", () => {
    const es = displayEdges(g, visibleNodes(g, null, true), true);
    expect(es.map((e) => [e.from, e.to, e.id, e.base])).toEqual([["app", "ds:pg", "e0~0", "e0"], ["app", "ds:redis", "e0~1", "e0"]]);
  });
  it("draws the stored edge when both ends are visible, and never invents links in the other lenses", () => {
    expect(displayEdges(g, visibleNodes(g, null, false), false).map((e) => e.id)).toEqual(["e0"]);
  });
  it("leaves a map stored before parts existed exactly as it was, so no link vanishes into a hidden group", () => {
    const old = { ...g, edges: [{ ...g.edges[0], parts: undefined }] };
    expect(visibleNodes(old, null, true).map((x) => x.id)).toContain("cl:data");
    expect(displayEdges(old, visibleNodes(old, null, true), true).map((e) => e.id)).toEqual(["e0"]);
  });
});
