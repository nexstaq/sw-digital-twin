import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import type { LiveEvent } from "@/lib/live/events";
import { agentColor, provenance } from "./provenance";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [], criticality: 2, ...o });
const wr = (ts: number, path: string, agent?: string, op: "write" | "edit" | "read" = "edit"): LiveEvent => ({ seq: ts, ts, session: "s", kind: "tool", agent, op, path });

const graph: TwinGraph = {
  repo: "o/r", deploys: [],
  nodes: [
    node("svc", { evidence: [{ path: "src/index.ts" }] }),
    node("grp", { level: 1, parentId: "svc", evidence: [{ path: "src/api/a.ts" }] }),
    node("leaf", { level: 2, parentId: "grp", evidence: [{ path: "src/api/leaf/route.ts" }] }),
  ],
  edges: [],
};

describe("provenance", () => {
  it("credits two agents on one block, newest ts per agent", () => {
    const m = provenance([wr(1, "src/api/a.ts", "x"), wr(5, "src/api/a.ts", "x"), wr(3, "src/api/a.ts")], graph);
    expect(m.get("grp")).toEqual([{ agent: "x", writes: 2, lastTs: 5 }, { agent: "main", writes: 1, lastTs: 3 }]);
  });
  it("credits every ancestor", () => {
    const m = provenance([wr(1, "src/api/leaf/route.ts", "x", "write")], graph);
    for (const id of ["leaf", "grp", "svc"]) expect(m.get(id)).toEqual([{ agent: "x", writes: 1, lastTs: 1 }]);
  });
  it("orders by writes desc then name", () => {
    const m = provenance([wr(1, "src/index.ts", "b"), wr(2, "src/index.ts", "a"), wr(3, "src/index.ts", "c"), wr(4, "src/index.ts", "c")], graph);
    expect(m.get("svc")!.map((s) => s.agent)).toEqual(["c", "a", "b"]);
  });
  it("ignores unresolved paths and reads", () => {
    const m = provenance([wr(1, "nowhere/x.ts", "x"), wr(2, "src/index.ts", "x", "read")], graph);
    expect(m.size).toBe(0);
  });
});

describe("agentColor", () => {
  it("is stable, and main is the first palette colour", () => {
    expect(agentColor("main")).toBe("#5eb3ff");
    expect(agentColor("general-purpose")).toBe(agentColor("general-purpose"));
    expect(agentColor("general-purpose")).not.toBe(agentColor("main"));
  });
});
