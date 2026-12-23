import { describe, expect, it } from "vitest";
import { lineDiff } from "./lineDiff";

describe("lineDiff", () => {
  it("marks added and removed lines and keeps the rest", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" }, { kind: "del", text: "b" }, { kind: "add", text: "x" }, { kind: "same", text: "c" }, { kind: "add", text: "d" },
    ]);
  });
  it("is all same when nothing changed, and handles empty input", () => {
    expect(lineDiff("a\nb", "a\nb").every((l) => l.kind === "same")).toBe(true);
    expect(lineDiff("", "a").map((l) => l.kind)).toEqual(["del", "add"]);
  });
  it("falls back to replace-all for inputs too large to diff", () => {
    const big = Array.from({ length: 600 }, (_, i) => `l${i}`).join("\n");
    const d = lineDiff(big, big + "\nx");
    expect(d.filter((l) => l.kind === "del")).toHaveLength(600);
  });
});
