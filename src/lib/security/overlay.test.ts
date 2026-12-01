import { describe, expect, it } from "vitest";
import type { TriageEvent } from "./activity";
import { marksFrom, propagateToAncestors, verdictFor, type OverlayMark } from "./overlay";

const ev = (over: Partial<TriageEvent>): TriageEvent => ({
  id: "e1", ts: 1000, kind: "push", sha: "a".repeat(40), headline: "x", newIds: [], fixedIds: [], affectedNodes: [], ...over,
});

describe("verdictFor", () => {
  it("a pull_request is always 'review', whatever it found: nothing is merged yet", () => {
    expect(verdictFor(ev({ kind: "pull_request", newIds: ["n1"] }))).toBe("review");
    expect(verdictFor(ev({ kind: "pull_request", newIds: [] }))).toBe("review");
  });
  it("a push with a new finding is 'at-risk'", () => {
    expect(verdictFor(ev({ kind: "push", newIds: ["n1"] }))).toBe("at-risk");
  });
  it("a push with nothing new (fixed or unchanged) is 'clean'", () => {
    expect(verdictFor(ev({ kind: "push", newIds: [], fixedIds: ["f1"] }))).toBe("clean");
    expect(verdictFor(ev({ kind: "push", newIds: [], fixedIds: [] }))).toBe("clean");
  });
});

describe("marksFrom", () => {
  const WINDOW = 10_000;

  it("marks every node a recent event's blast radius touched", () => {
    const m = marksFrom([ev({ ts: 9000, affectedNodes: ["a", "b"] })], WINDOW, 10_000);
    expect([...m.keys()].sort()).toEqual(["a", "b"]);
  });
  it("drops an event once it is past the window", () => {
    const m = marksFrom([ev({ ts: 0, affectedNodes: ["a"] })], WINDOW, 10_001);
    expect(m.size).toBe(0);
  });
  it("age is 0 right when it happens and approaches 1 at the edge of the window", () => {
    const fresh = marksFrom([ev({ ts: 10_000, affectedNodes: ["a"] })], WINDOW, 10_000);
    expect(fresh.get("a")!.age).toBe(0);
    const stale = marksFrom([ev({ ts: 0, affectedNodes: ["a"] })], WINDOW, 10_000);
    expect(stale.get("a")!.age).toBe(1);
  });
  it("a node touched by more than one event keeps its most recent verdict, not the oldest, regardless of array order", () => {
    const older = ev({ id: "older", ts: 1000, kind: "push", newIds: ["f1"], affectedNodes: ["a"] }); // at-risk
    const newer = ev({ id: "newer", ts: 5000, kind: "push", newIds: [], affectedNodes: ["a"] }); // clean, newer: should win
    expect(marksFrom([older, newer], WINDOW, 10_000).get("a")!.verdict).toBe("clean");
    expect(marksFrom([newer, older], WINDOW, 10_000).get("a")!.verdict).toBe("clean"); // newer listed first: still wins
  });
  it("ignores a future-dated event (clock skew), rather than showing a negative age", () => {
    const m = marksFrom([ev({ ts: 10_500, affectedNodes: ["a"] })], WINDOW, 10_000);
    expect(m.size).toBe(0);
  });
  it("an empty event list gives an empty map", () => {
    expect(marksFrom([], WINDOW, 10_000)).toEqual(new Map());
  });
});

describe("propagateToAncestors", () => {
  const mark = (verdict: OverlayMark["verdict"], age: number): OverlayMark => ({ verdict, age });
  // route -> group -> service -> block
  const ancestorsOf = (id: string): string[] => ({ route: ["group", "service", "block"], other: ["group", "service", "block"] })[id] ?? [];

  it("marks the touched node itself and every ancestor", () => {
    const m = propagateToAncestors(new Map([["route", mark("at-risk", 0.1)]]), ancestorsOf);
    expect([...m.keys()].sort()).toEqual(["block", "group", "route", "service"]);
  });
  it("an ancestor shared by two descendants takes the worse verdict, regardless of which is listed first", () => {
    expect(propagateToAncestors(new Map([["route", mark("clean", 0.1)], ["other", mark("at-risk", 0.5)]]), ancestorsOf).get("block")!.verdict).toBe("at-risk");
    expect(propagateToAncestors(new Map([["route", mark("at-risk", 0.5)], ["other", mark("clean", 0.1)]]), ancestorsOf).get("block")!.verdict).toBe("at-risk"); // worse one listed first: still wins
  });
  it("when both descendants agree on verdict, the fresher (lower age) one wins", () => {
    const marks = new Map([["route", mark("clean", 0.8)], ["other", mark("clean", 0.1)]]);
    expect(propagateToAncestors(marks, ancestorsOf).get("block")!.age).toBe(0.1);
  });
  it("a node with no ancestors only marks itself", () => {
    const m = propagateToAncestors(new Map([["lonely", mark("clean", 0)]]), () => []);
    expect([...m.keys()]).toEqual(["lonely"]);
  });
  it("an empty map gives an empty map", () => {
    expect(propagateToAncestors(new Map(), ancestorsOf)).toEqual(new Map());
  });
});
