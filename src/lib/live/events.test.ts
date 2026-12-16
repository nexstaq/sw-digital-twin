import { describe, expect, it, beforeEach } from "vitest";
import { cleanLabel, cleanPath, draftBlocks, draftMarks, liveMarks, LiveEventInput, purposesOf, withDrafts, rosterFrom, type LiveEvent } from "./events";
import { pushLive, liveEvents, resetLive } from "./store";
import type { TwinGraph } from "@/lib/graph/types";

const ev = (o: Partial<LiveEvent> & { ts: number }): LiveEvent => ({ seq: 1, session: "s1", kind: "tool", agent: "main", ...o });
const graph = { nodes: [{ id: "api", kind: "service", level: 1, evidence: [{ path: "src/api/index.ts" }] }], edges: [] } as unknown as TwinGraph;

describe("cleanPath", () => {
  it("keeps repo-relative paths and rejects anything that escapes the repo", () => {
    expect(cleanPath("./src/a.ts")).toBe("src/a.ts");
    expect(cleanPath("/etc/passwd")).toBeUndefined();
    expect(cleanPath("../x")).toBeUndefined();
    expect(cleanPath("a/../b")).toBeUndefined();
    expect(cleanPath("C:\\x")).toBeUndefined();
    expect(cleanPath("")).toBeUndefined();
  });
});

describe("rosterFrom", () => {
  it("separates the main session from subagents and reports working vs idle by recency", () => {
    const now = 100_000;
    const r = rosterFrom([
      ev({ ts: now - 1_000, op: "edit", tool: "Edit", path: "src/a.ts" }),
      ev({ ts: now - 60_000, agent: "Explore", agentId: "x1", op: "read", tool: "Read" }),
    ], now);
    expect(r.map((a) => [a.name, a.state])).toEqual([["main", "working"], ["Explore", "idle"]]);
    expect(r[0].edits).toBe(1);
  });
  it("marks a stopped subagent and an ended session as finished, and drops long-idle rows", () => {
    const now = 1_000_000;
    const r = rosterFrom([
      ev({ ts: now - 5_000, kind: "subagent_stop", agent: "Plan", agentId: "p" }),
      ev({ ts: now - 900_000, session: "old" }),
      ev({ ts: now - 2_000, session: "s2", kind: "tool" }), ev({ ts: now - 1_000, session: "s2", kind: "session_end" }),
    ], now);
    expect(r.find((a) => a.name === "Plan")?.state).toBe("done");
    expect(r.find((a) => a.session === "old")).toBeUndefined();
    expect(r.find((a) => a.session === "s2")?.state).toBe("done");
  });
});

describe("rosterFrom last action", () => {
  it("shows the path of the latest call, not one left over from an earlier tool", () => {
    const r = rosterFrom([ev({ ts: 1, tool: "Read", op: "read", path: "a.ts" }), ev({ ts: 2, tool: "Bash", op: "run" })], 3);
    expect(r[0]).toMatchObject({ lastTool: "Bash", lastPath: undefined });
  });
});

describe("liveMarks", () => {
  it("lights the owning block for writes/edits only, never reads, and fades with age", () => {
    const now = 100_000;
    const m = liveMarks([ev({ ts: now - 30_000, op: "edit", path: "src/api/index.ts" }), ev({ ts: now, op: "read", path: "elsewhere/x.ts" })], graph, 60_000, now);
    expect([...m.keys()]).toEqual(["api"]);
    expect(m.get("api")).toEqual({ verdict: "working", age: 0.5 });
    expect(liveMarks([ev({ ts: now - 61_000, op: "write", path: "src/api/index.ts" })], graph, 60_000, now).size).toBe(0);
  });
});

describe("store", () => {
  beforeEach(resetLive);
  it("stamps server time and sequence, sanitises paths, and caps the log", () => {
    const e = pushLive("O/R", { session: "s", kind: "tool", path: "/abs/leak" }, 5);
    expect(e).toMatchObject({ seq: 1, ts: 5, path: undefined });
    for (let i = 0; i < 600; i++) pushLive("o/r", { session: "s", kind: "tool", path: "a.ts" }, 6);
    expect(liveEvents("o/r", 6).length).toBe(500);
  });
});

describe("draftBlocks (L1)", () => {
  const now = 100_000;
  it("makes a draft for a new folder, grouping its files, but not for edits to code the map already owns", () => {
    const d = draftBlocks([
      ev({ ts: now - 2_000, op: "write", tool: "Write", path: "services/billing/index.ts" }),
      ev({ ts: now - 1_000, op: "write", tool: "Write", path: "services/billing/db.ts" }),
      ev({ ts: now - 1_000, op: "edit", tool: "Edit", path: "src/api/index.ts" }),
      ev({ ts: now - 1_000, op: "read", tool: "Read", path: "tools/x.ts" }),
      ev({ ts: now - 1_000, op: "write", tool: "Write", path: "README.md" }),
    ], graph, 60_000, now);
    expect(d).toEqual([{ id: "draft:services/billing", dir: "services/billing", files: 2, lastTs: now - 1_000 }]);
  });
  it("expires with the window and adds a dashed unscanned node plus a working mark", () => {
    expect(draftBlocks([ev({ ts: now - 61_000, op: "write", path: "tools/x.ts" })], graph, 60_000, now)).toEqual([]);
    const drafts = draftBlocks([ev({ ts: now - 30_000, op: "write", path: "tools/x.ts" })], graph, 60_000, now);
    const g = withDrafts(graph, drafts);
    expect(g.nodes.at(-1)).toMatchObject({ id: "draft:tools", state: "unknown", evidence: [] });
    expect(draftMarks(drafts, 60_000, now).get("draft:tools")).toEqual({ verdict: "working", age: 0.5 });
    expect(withDrafts(graph, [])).toBe(graph);
  });
});

describe("subagent purpose (traceability)", () => {
  const spawn = (ts: number, id: string, label: string): LiveEvent => ({ seq: ts, ts, session: "s", kind: "tool", agent: "main", tool: "Agent", op: "other", label, spawns: id });
  const act = (ts: number, id: string): LiveEvent => ({ seq: ts, ts, session: "s", kind: "tool", agent: "general-purpose", agentId: id, tool: "Edit", op: "edit", path: "src/a.ts" });
  it("ties each spawn's description to its own subagent, even for two of the same type", () => {
    const rows = rosterFrom([spawn(1, "a1", "Build the model"), spawn(2, "a2", "Build the panel"), act(3, "a1"), act(4, "a2")], 5);
    expect(rows.filter((r) => r.name === "general-purpose").map((r) => [r.key.split(":")[1], r.purpose]).sort()).toEqual([["a1", "Build the model"], ["a2", "Build the panel"]]);
    expect(purposesOf([spawn(1, "a1", "x")]).get("a1")).toBe("x");
  });
  it("cleans a label to one short line, and the schema accepts label and spawns", () => {
    expect(cleanLabel("a\n\tb   c")).toBe("a b c");
    expect(cleanLabel("   ")).toBeUndefined();
    const ok = LiveEventInput.parse({ session: "s", kind: "tool", tool: "Agent", label: "Build\nit", spawns: "a1" });
    expect(ok.label).toBe("Build it");
  });
});
