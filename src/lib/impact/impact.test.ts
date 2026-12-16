import { describe, expect, it } from "vitest";
import type { TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";
import type { LiveEvent } from "@/lib/live/events";
import type { EdgeRisk } from "@/lib/security/edges";
import { impactMarkdown, sessionImpact } from "./impact";

const node = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "package", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [], criticality: 2, ...o });
const edge = (from: string, to: string, o: Partial<TwinEdge> = {}): TwinEdge => ({ id: `${from}>${to}`, from, to, kind: "calls", throughput: 0.3, errorRate: 0, ...o });
const wr = (ts: number, path: string, agent?: string, op: "write" | "edit" = "edit"): LiveEvent => ({ seq: ts, ts, session: "s", kind: "tool", ...(agent ? { agent } : {}), op, path });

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
const risk = (level: EdgeRisk["level"], score: number): EdgeRisk => ({ edgeId: "route:new>ext", level, score, factors: [], boundary: "third-party", incomplete: false } as unknown as EdgeRisk);

describe("sessionImpact", () => {
  const events = [wr(1_000, "src/api/new/route.ts", "general-purpose", "write"), wr(2_000, "src/api/new/route.ts", "general-purpose"), wr(61_000, "src/index.ts")];

  it("summarises blocks (new ones first), agents, files and duration", () => {
    const s = sessionImpact(events, graph);
    expect(s.durationMs).toBe(60_000);
    expect(s.agents).toEqual(["general-purpose", "main"]);
    expect(s.filesWritten).toBe(2);
    expect(s.blocks.map((b) => [b.label, b.isNew])).toEqual([["POST /api/new", true], ["svc", false]]);
    expect(s.links.map((l) => l.label)).toEqual(["POST /api/new → Stripe"]);
  });
  it("shows a new link as not rated yet without evidence, and uses the rating when there is one", () => {
    const none = sessionImpact(events, graph);
    expect(none.links[0]!.level).toBe("unknown");
    expect(none.worst).toBeNull();
    expect(none.headline).toContain("not rated yet");
    const rated = sessionImpact(events, graph, new Map([["route:new>ext", risk("medium", 30)]]));
    expect(rated.worst).toMatchObject({ level: "medium", score: 30 });
    expect(rated.headline).toContain("worst: medium risk");
  });
  it("says plainly when nothing was written", () => {
    expect(sessionImpact([], graph).headline).toBe("No files were written in this session.");
    expect(sessionImpact([{ seq: 1, ts: 1, session: "s", kind: "tool", op: "read", path: "src/index.ts" }], graph).blocks.filter((b) => !b.isNew)).toEqual([]);
  });
  it("exports Markdown with names and counts only, never paths", () => {
    const md = impactMarkdown(sessionImpact(events, graph, new Map([["route:new>ext", risk("high", 50)]])));
    expect(md).toContain("- new: POST /api/new")
    expect(md).toContain("- svc (1 file)");
    expect(md).toContain("- POST /api/new → Stripe: high risk (50/100)");
    expect(md).toContain("Agents: general-purpose, main");
    expect(md).not.toContain("src/");
  });
});
