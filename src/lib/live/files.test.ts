import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import type { LiveEvent } from "./events";
import { fileChanges, filesFor } from "./files";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [], criticality: 2, ...o });
const wr = (ts: number, path: string, agent?: string, op: "write" | "edit" | "read" = "edit"): LiveEvent => ({ seq: ts, ts, session: "s", kind: "tool", ...(agent ? { agent } : {}), op, path });
const graph: TwinGraph = {
  repo: "o/r", deploys: [], edges: [],
  nodes: [
    node("svc", { evidence: [{ path: "src/index.ts" }] }),
    node("grp", { level: 1, parentId: "svc", evidence: [{ path: "src/api/a.ts" }] }),
  ],
};

describe("fileChanges", () => {
  const files = fileChanges([wr(1, "src/api/a.ts", "general-purpose"), wr(2, "src/api/a.ts", "main"), wr(3, "src/api/a.ts", "main"), wr(4, "src/index.ts", undefined, "write"), wr(5, "src/api/a.ts", "main", "read"), wr(6, "nowhere/x.ts")], graph, undefined, 10);
  it("groups writes by file with who did them, newest first, ignoring reads", () => {
    expect(files.map((f) => f.path)).toEqual(["nowhere/x.ts", "src/index.ts", "src/api/a.ts"]);
    const a = files.find((f) => f.path === "src/api/a.ts")!;
    expect(a.writes).toBe(3);
    expect(a.agents).toEqual([{ agent: "main", writes: 2 }, { agent: "general-purpose", writes: 1 }]);
    expect(files.find((f) => f.path === "src/index.ts")!.created).toBe(true);
  });
  it("says which block each file belongs to, or none", () => {
    expect(files.find((f) => f.path === "src/api/a.ts")!.nodeId).toBe("grp");
    expect(files.find((f) => f.path === "nowhere/x.ts")!.nodeId).toBeNull();
  });
  it("splits a block's files into its own and those inside it", () => {
    expect(filesFor(files, graph, "svc").self.map((f) => f.path)).toEqual(["src/index.ts"]);
    expect(filesFor(files, graph, "svc").inside.map((f) => f.path)).toEqual(["src/api/a.ts"]);
    expect(filesFor(files, graph, "grp").inside).toEqual([]);
  });
  it("respects the window", () => {
    expect(fileChanges([wr(1, "src/index.ts")], graph, 5, 100)).toEqual([]);
  });
});
