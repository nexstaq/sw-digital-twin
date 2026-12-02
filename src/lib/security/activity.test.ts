import { describe, expect, it } from "vitest";
import type { IncrementalResult } from "./incremental";
import { appendEvent, buildTriageEvent, MAX_EVENTS, type TriageEvent } from "./activity";

const result = (over: Partial<IncrementalResult> = {}): IncrementalResult => ({
  repo: "acme/shop", sha: "a".repeat(40), changedFiles: [], affectedNodes: [],
  newOrChanged: [], fixed: [], set: undefined as never, triage: undefined as never, ...over,
});

describe("buildTriageEvent", () => {
  it("headlines the new and fixed counts together when both are present", () => {
    const e = buildTriageEvent({ kind: "push" }, result({ newOrChanged: [{ id: "a" } as never], fixed: ["b", "c"] }), 1000);
    expect(e.headline).toBe("1 new finding, 2 findings fixed");
  });
  it("says there is nothing new when both lists are empty", () => {
    expect(buildTriageEvent({ kind: "push" }, result(), 1000).headline).toBe("No new findings");
  });
  it("carries only ids, never a finding's own text", () => {
    const e = buildTriageEvent({ kind: "push" }, result({ newOrChanged: [{ id: "n1" } as never], fixed: ["f1"] }), 1000);
    expect(e.newIds).toEqual(["n1"]);
    expect(e.fixedIds).toEqual(["f1"]);
    expect(JSON.stringify(e)).not.toContain("title");
  });
  it("carries the scan's own blast radius, for the live map overlay (Z4)", () => {
    const e = buildTriageEvent({ kind: "push" }, result({ affectedNodes: ["n1", "n2"] }), 1000);
    expect(e.affectedNodes).toEqual(["n1", "n2"]);
  });
  it("carries the PR number only when given one, and distinguishes push from pull_request", () => {
    expect(buildTriageEvent({ kind: "push" }, result(), 1000).prNumber).toBeUndefined();
    const e = buildTriageEvent({ kind: "pull_request", prNumber: 7 }, result(), 1000);
    expect(e.kind).toBe("pull_request");
    expect(e.prNumber).toBe(7);
  });
  it("gives each event a distinct, stable id built from its sha, kind and time", () => {
    const a = buildTriageEvent({ kind: "push" }, result({ sha: "a".repeat(40) }), 1000);
    const b = buildTriageEvent({ kind: "push" }, result({ sha: "b".repeat(40) }), 1000);
    expect(a.id).not.toBe(b.id);
  });
  it("carries the agent tag only when one was detected, never a bare absent field", () => {
    expect(buildTriageEvent({ kind: "push" }, result(), 1000).agent).toBeUndefined();
    expect(buildTriageEvent({ kind: "push", agent: null }, result(), 1000).agent).toBeUndefined();
    const e = buildTriageEvent({ kind: "push", agent: { name: "Claude Code", confidence: "high" } }, result(), 1000);
    expect(e.agent).toEqual({ name: "Claude Code", confidence: "high" });
  });
  it("carries a gate verdict only when it actually blocked, never a non-blocking one", () => {
    expect(buildTriageEvent({ kind: "pull_request" }, result(), 1000).gate).toBeUndefined();
    expect(buildTriageEvent({ kind: "pull_request", gate: { blocked: false } }, result(), 1000).gate).toBeUndefined();
    const e = buildTriageEvent({ kind: "pull_request", gate: { blocked: true, reason: "REASON-CANARY" } }, result(), 1000);
    expect(e.gate).toEqual({ blocked: true, reason: "REASON-CANARY" });
  });
  it("carries its source only when set, so the feed can label a direct agent-token submission (Z5)", () => {
    expect(buildTriageEvent({ kind: "push" }, result(), 1000).source).toBeUndefined();
    expect(buildTriageEvent({ kind: "push", source: "agent-webhook" }, result(), 1000).source).toBe("agent-webhook");
  });
});

describe("appendEvent", () => {
  const ev = (id: string): TriageEvent => ({ id, ts: 1, kind: "push", sha: "a".repeat(40), headline: "x", newIds: [], fixedIds: [], affectedNodes: [] });

  it("appends to the end, oldest first", () => {
    expect(appendEvent([ev("a")], ev("b")).map((e) => e.id)).toEqual(["a", "b"]);
  });
  it("drops the oldest once past MAX_EVENTS, never the newest", () => {
    const full = Array.from({ length: MAX_EVENTS }, (_, i) => ev(`e${i}`));
    const r = appendEvent(full, ev("new"));
    expect(r).toHaveLength(MAX_EVENTS);
    expect(r.at(-1)!.id).toBe("new");
    expect(r[0].id).toBe("e1"); // e0 was dropped
  });
  it("never mutates the array it was given", () => {
    const before = [ev("a")];
    const snapshot = [...before];
    appendEvent(before, ev("b"));
    expect(before).toEqual(snapshot);
  });
});
