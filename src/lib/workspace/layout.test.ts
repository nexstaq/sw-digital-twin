import { describe, expect, it } from "vitest";
import { BOX_H, BOX_W, leavePoint, placeApps } from "./layout";

describe("placeApps", () => {
  it("centres one, puts two side by side, and rings the rest without overlap", () => {
    expect(placeApps(1)).toEqual([{ x: 0, y: 0 }]);
    const two = placeApps(2);
    expect(two[1].x - two[0].x).toBeGreaterThan(BOX_W);
    for (const n of [3, 5, 8]) {
      const p = placeApps(n);
      expect(p).toHaveLength(n);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const overlapX = Math.abs(p[i].x - p[j].x) < BOX_W, overlapY = Math.abs(p[i].y - p[j].y) < BOX_H;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });
});

describe("leavePoint", () => {
  it("leaves a box through the side facing the target, with a gap", () => {
    expect(leavePoint({ x: 0, y: 0 }, { x: 500, y: 0 }, 8)).toEqual({ x: BOX_W / 2 + 8, y: 0 });
    expect(leavePoint({ x: 0, y: 0 }, { x: 0, y: -500 }, 8)).toEqual({ x: 0, y: -(BOX_H / 2 + 8) });
  });
  it("does not move when the target is the same point", () => {
    expect(leavePoint({ x: 3, y: 4 }, { x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
  });
});
