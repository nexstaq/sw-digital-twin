import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { declaredFlows } from "./derive";
import { starterFlows } from "./starter";

const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const g: TwinGraph = {
  repo: "a/b", deploys: [], edges: [],
  nodes: [
    n("pkg:.", { label: "shop" }),
    n("r1", { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: "POST /api/orders" }),
    n("r2", { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: 'GET /api/x: "odd"' }),
    n("grp", { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: "Pages (12 routes)" }),
    n("ds", { level: 1, parentId: "cl:data", kind: "datastore", label: "PostgreSQL" }),
  ],
};

describe("starterFlows", () => {
  it("drafts flows from blocks that exist, and the draft passes the declared-flow check", () => {
    const { yaml, suggestions } = starterFlows(g);
    expect(suggestions).toBe(2);
    expect(yaml).toContain('"POST /api/orders"');
    expect(yaml).not.toContain("12 routes"); // a group of routes is not one path
    const { flows, errors } = declaredFlows(g, yaml);
    // every name resolves to a block; the only notes are that no link is known to the data store yet, which the draft does not claim
    expect(errors.filter((e) => /No component/.test(e))).toEqual([]);
    expect(errors.every((e) => /No link is known/.test(e))).toBe(true);
    expect(flows).toHaveLength(2);
  });
  it("quotes awkward names so the file stays valid YAML", () => {
    expect(starterFlows(g).yaml).toContain('\\"odd\\"');
  });
  it("falls back to service to data store, then to a commented example, never inventing a block", () => {
    const noRoutes = { ...g, nodes: g.nodes.filter((x) => x.kind !== "endpoint") };
    expect(starterFlows(noRoutes)).toMatchObject({ suggestions: 1 });
    const empty = starterFlows({ ...g, nodes: [n("pkg:.", { label: "shop" })] });
    expect(empty.suggestions).toBe(0);
    expect(empty.yaml.split("\n").filter((l) => l.startsWith("  - ")).length).toBe(0); // the example is commented out
  });
  it("suggests at most three", () => {
    const many = { ...g, nodes: [...g.nodes, ...[3, 4, 5, 6].map((i) => n(`rx${i}`, { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: `GET /api/${i}` }))] };
    expect(starterFlows(many).suggestions).toBe(3);
  });
});
