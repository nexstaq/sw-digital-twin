import { describe, expect, it } from "vitest";
import type { TwinGraph } from "@/lib/graph/types";
import type { LiveEvent } from "@/lib/live/events";
import { operationLines } from "./operations";

const graph = { nodes: [{ id: "api", label: "Orders API", kind: "service", level: 1, evidence: [{ path: "src/api/index.ts" }] }], edges: [] } as unknown as TwinGraph;
const ev = (seq: number, o: Partial<LiveEvent>): LiveEvent => ({ seq, ts: 1000 + seq, session: "s1", kind: "tool", ...o });

describe("operationLines", () => {
  it("orders newest first and defaults the agent to main", () => {
    const l = operationLines([ev(1, { op: "read", path: "a/b/c.ts" }), ev(2, { op: "edit", path: "a/b/d.ts", agent: "Explore" })], graph);
    expect(l.map((x) => x.verb)).toEqual(["edited", "read"]);
    expect(l[0].agent).toBe("Explore");
    expect(l[1].agent).toBe("main");
    expect(new Set(l.map((x) => x.id)).size).toBe(2);
  });
  it("names targets by the last two path segments and skips other ops", () => {
    const l = operationLines([ev(1, { op: "write", path: "src/app/orders/route.ts" }), ev(2, { op: "other", path: "x.ts" })], graph);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: "write", verb: "wrote", target: "orders/route.ts" });
    expect(l[0].nodeId).toBeUndefined();
  });
  it("uses the block label and nodeId when the path resolves to a block", () => {
    const l = operationLines([ev(1, { op: "edit", path: "src/api/index.ts" })], graph);
    expect(l[0]).toMatchObject({ target: "Orders API", nodeId: "api" });
  });
  it("never leaks command text", () => {
    const l = operationLines([ev(1, { op: "run", tool: "Bash", path: "rm -rf secret" })], graph);
    expect(l[0]).toMatchObject({ kind: "run", verb: "ran a command", target: "" });
    expect(JSON.stringify(l)).not.toContain("secret");
  });
  it("describes session and subagent events", () => {
    const l = operationLines([
      ev(1, { kind: "session_start" }), ev(2, { kind: "subagent_start", agent: "Plan" }),
      ev(3, { kind: "subagent_stop", agent: "Plan" }), ev(4, { kind: "session_end" }),
    ], graph);
    expect(l.map((x) => `${x.kind}:${x.verb}:${x.target}`)).toEqual(["session:ended the session:", "agent:finished:Plan", "agent:started:Plan", "session:started a session:"]);
  });
  it("caps with limit", () => {
    const events = Array.from({ length: 50 }, (_, i) => ev(i, { op: "read", path: "a/b.ts" }));
    expect(operationLines(events, graph)).toHaveLength(30);
    expect(operationLines(events, graph, 5)).toHaveLength(5);
  });
});
