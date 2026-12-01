import { describe, expect, it } from "vitest";
import { triage } from "./engine";

interface Item { id: string; weight: number; group?: string }
const run = (items: Item[]) => triage({ items, id: (i) => i.id, score: (i) => ({ score: i.weight, reasons: [`weight ${i.weight}`] }), groupKey: (i) => i.group });

describe("triage: domain-agnostic ranking", () => {
  it("ranks highest score first", () => {
    const r = run([{ id: "a", weight: 1 }, { id: "b", weight: 9 }, { id: "c", weight: 5 }]);
    expect(r.ranked.map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
  it("breaks a tie by id, so the order is always the same regardless of input order", () => {
    const a = run([{ id: "z", weight: 5 }, { id: "a", weight: 5 }]);
    const b = run([{ id: "a", weight: 5 }, { id: "z", weight: 5 }]);
    expect(a.ranked.map((x) => x.id)).toEqual(["a", "z"]);
    expect(b.ranked.map((x) => x.id)).toEqual(["a", "z"]);
  });
  it("never invents a reason: it carries exactly what the caller's score function returned", () => {
    const r = run([{ id: "a", weight: 3 }]);
    expect(r.ranked[0].reasons).toEqual(["weight 3"]);
  });
  it("falls back to a placeholder only if the caller returns no reasons at all, never an empty list", () => {
    const r = triage({ items: [{ id: "a" }], id: (i: { id: string }) => i.id, score: () => ({ score: 1, reasons: [] }) });
    expect(r.ranked[0].reasons).toEqual(["no reason was given"]);
  });

  it("groups items sharing a group key into one chain, ordered internally by score", () => {
    const r = run([{ id: "a", weight: 1, group: "g1" }, { id: "b", weight: 9, group: "g1" }, { id: "c", weight: 5 }]);
    expect(r.chains).toHaveLength(1);
    expect(r.chains[0].key).toBe("g1");
    expect(r.chains[0].items.map((x) => x.id)).toEqual(["b", "a"]);
    expect(r.chains[0].score).toBe(9); // the chain's own score is its top item's score
  });
  it("an item with no group key never appears in any chain, only in the ranked list", () => {
    const r = run([{ id: "a", weight: 1 }]);
    expect(r.chains).toEqual([]);
    expect(r.ranked).toHaveLength(1);
  });
  it("orders chains by their own top score, ties broken by key", () => {
    const r = run([{ id: "a", weight: 2, group: "low" }, { id: "b", weight: 8, group: "high" }]);
    expect(r.chains.map((c) => c.key)).toEqual(["high", "low"]);
  });
  it("with no groupKey function at all, nothing is grouped and no items are lost", () => {
    const r = triage({ items: [{ id: "a", weight: 1 }], id: (i: Item) => i.id, score: (i: Item) => ({ score: i.weight, reasons: ["x"] }) });
    expect(r.chains).toEqual([]);
    expect(r.ranked).toHaveLength(1);
  });

  it("is pure: never mutates the items it was given", () => {
    const items: Item[] = [{ id: "a", weight: 1 }, { id: "b", weight: 2 }];
    const before = JSON.stringify(items);
    run(items);
    expect(JSON.stringify(items)).toBe(before);
  });
  it("an empty input gives an empty result, not an error", () => {
    expect(run([])).toEqual({ ranked: [], chains: [] });
  });
});
