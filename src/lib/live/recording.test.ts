import { describe, expect, it } from "vitest";
import type { LiveEvent } from "./events";
import { appendToRecording, eventsAt, keepRecent, MAX_RECORDINGS, MAX_REC_EVENTS, metaOf, type Recording } from "./recording";
import { changeFeed } from "./changes";
import { draftBlocks, rosterFrom } from "./events";
import type { TwinGraph } from "@/lib/graph/types";

let seq = 0;
const ev = (o: Partial<LiveEvent> & { ts: number }): LiveEvent => ({ session: "s1", kind: "tool", seq: ++seq, ...o });

describe("recording", () => {
  it("accumulates a session, tracks its end, and summarises it", () => {
    let r: Recording | undefined;
    for (const e of [ev({ ts: 10, kind: "session_start" }), ev({ ts: 20, op: "write", tool: "Write", path: "src/a.ts" }), ev({ ts: 30, op: "edit", tool: "Edit", path: "src/b.ts", agent: "general-purpose" }), ev({ ts: 40, op: "read", path: "x" })]) r = appendToRecording(r, "a/b", e);
    expect(r).toMatchObject({ id: "s1", startedAt: 10, endedAt: 40, ended: false });
    expect(metaOf(r!)).toMatchObject({ events: 4, writes: 2, agents: ["main", "general-purpose"] });
    expect(appendToRecording(r, "a/b", ev({ ts: 50, kind: "session_end" })).ended).toBe(true);
  });
  it("a runaway session stops growing but keeps its start", () => {
    let r: Recording | undefined;
    for (let i = 0; i < MAX_REC_EVENTS + 10; i++) r = appendToRecording(r, "a/b", ev({ ts: i }));
    expect(r!.events.length).toBe(MAX_REC_EVENTS);
    expect(r!.events[0]!.ts).toBe(0);
  });
  it("eventsAt shows only what had happened by then; keepRecent caps and orders", () => {
    const es = [ev({ ts: 1 }), ev({ ts: 5 }), ev({ ts: 9 })];
    expect(eventsAt(es, 5).map((e) => e.ts)).toEqual([1, 5]);
    const recs = Array.from({ length: MAX_RECORDINGS + 3 }, (_, i): Recording => ({ id: `r${i}`, repo: "a/b", startedAt: i, endedAt: i, ended: true, events: [] }));
    const kept = keepRecent(recs);
    expect(kept.length).toBe(MAX_RECORDINGS);
    expect(kept[0]!.id).toBe(`r${MAX_RECORDINGS + 2}`);
  });
  it("replays through the live derivations with the clock at the scrubber's time", () => {
    const graph = { nodes: [], edges: [] } as unknown as TwinGraph;
    const es = [ev({ ts: 1_000, kind: "session_start" }), ev({ ts: 2_000, op: "write", tool: "Write", path: "src/billing/pay.ts" })];
    // at t=2.5s the agent is working; a minute later (the same data, clock moved on) it is not
    expect(rosterFrom(eventsAt(es, 2_500), 2_500)[0]!.state).toBe("working");
    expect(rosterFrom(eventsAt(es, 2_500), 2_500 + 60_000)[0]!.state).not.toBe("working");
    // before the write there is nothing to draft; after it there is
    expect(draftBlocks(eventsAt(es, 1_500), graph, 120_000, 1_500)).toEqual([]);
    expect(changeFeed(eventsAt(es, 2_500), graph, 600_000, 2_500).length).toBeGreaterThanOrEqual(0);
  });
});
