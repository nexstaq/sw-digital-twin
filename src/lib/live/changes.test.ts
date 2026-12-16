import { describe, expect, it } from "vitest";
import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";
import { changeFeed, changeSummary, jumpTarget } from "./changes";
import type { LiveEvent } from "./events";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [], criticality: 2, ...o });
const edge = (from: string, to: string, o: Partial<TwinEdge> = {}): TwinEdge => ({ id: `${from}>${to}`, from, to, kind: "calls", throughput: 0.3, errorRate: 0, ...o });
const wr = (ts: number, path: string, agent = "main", op: "write" | "edit" = "edit"): LiveEvent => ({ seq: ts, ts, session: "s", kind: "tool", agent, op, path });

const graph: TwinGraph = {
  repo: "o/r", deploys: [],
  nodes: [
    node("svc", { evidence: [{ path: "src/index.ts" }] }),
    node("grp", { level: 1, parentId: "svc", evidence: [{ path: "src/api/a.ts" }] }),
    node("route:new", { level: 2, parentId: "grp", label: "POST /api/new", provisional: true, evidence: [{ path: "src/api/new/route.ts" }] }),
    node("ext", { label: "Stripe", kind: "external" }),
  ],
  edges: [edge("route:new", "ext", { provisional: true })],
};

describe("changeFeed", () => {
  const now = 100_000;
  const feed = changeFeed([wr(90_000, "src/api/new/route.ts", "general-purpose", "write"), wr(95_000, "src/index.ts")], graph, 60_000, now);
  it("lists a new block with who wrote it, a new link, and an edited existing block, newest first", () => {
    expect(feed.map((e) => [e.kind, e.label, e.agent])).toEqual([
      ["edited", "svc", "main"],
      ["added", "POST /api/new", "general-purpose"],
      ["linked", "POST /api/new → Stripe", "general-purpose"],
    ]);
  });
  it("never reports an edit of a brand-new block as an edit, and ages edits out of the window", () => {
    expect(feed.filter((e) => e.kind === "edited").map((e) => e.nodeId)).toEqual(["svc"]);
    expect(changeFeed([wr(1_000, "src/index.ts")], graph, 60_000, now).some((e) => e.kind === "edited")).toBe(false);
  });
  it("keeps an uncommitted block listed even when no recent write can be tied to it", () => {
    const f = changeFeed([], graph, 60_000, now);
    expect(f.map((e) => e.kind).sort()).toEqual(["added", "linked"]);
    expect(f.every((e) => e.ts === 0)).toBe(true);
  });
});

describe("changeSummary", () => {
  it("tells every ancestor what is inside it, and tells an edited block how many files", () => {
    const feed = changeFeed([wr(95_000, "src/index.ts"), wr(96_000, "src/index.ts")], graph, 60_000, 100_000);
    const s = changeSummary(feed, graph);
    expect(s.get("svc")).toMatchObject({ added: ["POST /api/new"], selfFiles: 1 });
    expect(s.get("grp")).toMatchObject({ added: ["POST /api/new"], edited: 0 });
    expect(s.get("grp")?.links).toBe(1); // the new link starts inside it
    expect(s.has("route:new")).toBe(false);
  });
});

describe("jumpTarget", () => {
  it("opens every ancestor and selects the block; null for a block that is gone", () => {
    expect(jumpTarget(graph, "route:new")).toEqual({ path: ["svc", "grp"], select: "route:new" });
    expect(jumpTarget(graph, "svc")).toEqual({ path: [], select: "svc" });
    expect(jumpTarget(graph, "nope")).toBeNull();
  });
});
