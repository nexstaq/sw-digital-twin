import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import type { LiveEvent } from "@/lib/live/events";
import { buildFlow } from "./timeline";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [], criticality: 2, ...o });
const graph: TwinGraph = { repo: "o/r", deploys: [], edges: [], nodes: [node("svc", { label: "Service", evidence: [{ path: "src/index.ts" }] })] };

let n = 0;
const ev = (ts: number, o: Partial<LiveEvent>): LiveEvent => ({ seq: ++n, ts, session: "s", kind: "tool", ...o });
const tool = (ts: number, op: LiveEvent["op"], path?: string, o: Partial<LiveEvent> = {}) => ev(ts, { kind: "tool", op, path, ...o });

describe("buildFlow", () => {
  it("empty events give a non-degenerate empty model", () => {
    expect(buildFlow([], graph, 5000)).toEqual({ start: 5000, end: 6000, lanes: [], handoffs: [], ticks: [] });
  });

  it("main only: one lane, marks by kind, labels", () => {
    const m = buildFlow([tool(0, "read", "src/index.ts"), tool(1000, "edit", "a/b/c.ts"), tool(2000, "write", "a/b/d.ts"), tool(3000, "other")], graph, 10_000);
    expect(m.lanes).toHaveLength(1);
    const [l] = m.lanes;
    expect([l.key, l.name, l.role]).toEqual(["main", "main", "main"]);
    expect(l.marks.map((x) => [x.kind, x.label, x.created])).toEqual([
      ["read", "Service", undefined], ["write", "b/c.ts", false], ["write", "b/d.ts", true], ["other", expect.any(String), undefined],
    ]);
    expect(l.marks[0].nodeId).toBe("svc");
    expect(l.marks[1].nodeId).toBeUndefined();
  });

  it("two parallel subagents of the same type get two lanes, with handoffs", () => {
    const m = buildFlow([
      ev(0, { kind: "session_start" }),
      ev(100, { kind: "subagent_start", agent: "coder", agentId: "a1" }),
      ev(200, { kind: "subagent_start", agent: "coder", agentId: "a2" }),
      tool(300, "edit", "x/y.ts", { agent: "coder", agentId: "a2" }),
      tool(400, "read", "x/z.ts", { agent: "coder", agentId: "a1" }),
      ev(500, { kind: "subagent_stop", agent: "coder", agentId: "a1" }),
    ], graph, 600);
    expect(m.lanes.map((l) => [l.key, l.name, l.role])).toEqual([["main", "main", "main"], ["a1", "coder", "subagent"], ["a2", "coder", "subagent"]]);
    expect(m.handoffs.map((h) => [h.from, h.to])).toEqual([["main", "a1"], ["main", "a2"]]);
    expect(m.handoffs[0].id).toMatch(/^s:\d+$/);
    expect(m.lanes[1].marks.map((x) => x.kind)).toEqual(["read"]);
    expect(m.lanes[2].marks.map((x) => x.kind)).toEqual(["write"]);
    expect([m.lanes[1].start, m.lanes[1].end]).toEqual([100, 500]);
  });

  it("creates a lane lazily from a tool event and orders by start", () => {
    const m = buildFlow([tool(0, "read", "a.ts"), tool(50, "read", "b.ts", { agent: "late", agentId: "L" }), ev(60, { kind: "subagent_start", agent: "early", agentId: "E" })], graph, 100);
    expect(m.lanes.map((l) => l.key)).toEqual(["main", "L", "E"]);
  });

  it("a run mark never leaks command text", () => {
    const m = buildFlow([tool(0, "run", "rm -rf /secret", { tool: "Bash" }), tool(10, "run")], graph, 100);
    expect(m.lanes[0].marks.map((x) => x.label)).toEqual(["ran a command", "ran a command"]);
    expect(JSON.stringify(m)).not.toContain("secret");
  });

  it("active vs finished", () => {
    const m = buildFlow([
      ev(0, { kind: "subagent_start", agent: "a", agentId: "1" }),
      ev(1000, { kind: "subagent_start", agent: "b", agentId: "2" }),
      ev(2000, { kind: "subagent_stop", agent: "a", agentId: "1" }),
      tool(60_000, "read", "q.ts", { agent: "b", agentId: "2" }),
      tool(60_000, "read", "q.ts"),
    ], graph, 70_000);
    const by = Object.fromEntries(m.lanes.map((l) => [l.key, l.active]));
    expect(by).toEqual({ main: true, "1": false, "2": true });
    const ended = buildFlow([tool(0, "read", "q.ts"), ev(10, { kind: "session_end" })], graph, 100);
    expect(ended.lanes[0].active).toBe(false);
    const stale = buildFlow([tool(0, "read", "q.ts"), tool(60_000, "read", "q.ts", { agent: "x", agentId: "x" })], graph, 100);
    expect(stale.lanes[0].active).toBe(false);
  });

  it("ticks span start..end with elapsed labels; end is the latest event, not now", () => {
    const m = buildFlow([tool(1000, "read", "a.ts"), tool(121_000, "read", "b.ts")], graph, 999_999);
    expect([m.start, m.end]).toEqual([1000, 121_000]);
    expect(m.ticks.map((t) => t.label)).toEqual(["0:00", "0:30", "1:00", "1:30", "2:00"]);
    expect(m.ticks[0].ts).toBe(1000);
    expect(m.ticks[4].ts).toBe(121_000);
  });

  it("a single event gets a non-degenerate axis", () => {
    const m = buildFlow([tool(5000, "read", "a.ts")], graph, 9000);
    expect([m.start, m.end]).toEqual([5000, 6000]);
    expect(m.ticks).toHaveLength(5);
  });

  it("names what each subagent was started to do and which skills it used, per lane", () => {
    const g = { repo: "o/r", deploys: [], nodes: [], edges: [] } as unknown as TwinGraph;
    const base = { session: "s", seq: 0 };
    const evs = [
      { ...base, seq: 1, ts: 1, kind: "tool", agent: "main", tool: "Agent", op: "other", label: "Build the model", spawns: "a1" },
      { ...base, seq: 2, ts: 2, kind: "tool", agent: "main", tool: "Agent", op: "other", label: "Build the panel", spawns: "a2" },
      { ...base, seq: 3, ts: 3, kind: "subagent_start", agent: "general-purpose", agentId: "a1" },
      { ...base, seq: 4, ts: 4, kind: "subagent_start", agent: "general-purpose", agentId: "a2" },
      { ...base, seq: 5, ts: 5, kind: "tool", agent: "general-purpose", agentId: "a1", tool: "Skill", op: "other", label: "vercel:deploy" },
    ] as unknown as LiveEvent[];
    const m = buildFlow(evs, g, 10);
    expect(m.lanes.filter((l) => l.role === "subagent").map((l) => [l.key, l.purpose, l.skills ?? []])).toEqual([["a1", "Build the model", ["vercel:deploy"]], ["a2", "Build the panel", []]]);
    expect(m.lanes[0]!.marks.map((x) => x.label)).toEqual(["delegated: Build the model", "delegated: Build the panel"]);
  });
});
