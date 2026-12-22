/** Where to put N application boxes so the links between them stay readable. Pure. Centres are in pixels. */
export const BOX_W = 280;
export const BOX_H = 168;

export function placeApps(n: number): { x: number; y: number }[] {
  if (n <= 0) return [];
  if (n === 1) return [{ x: 0, y: 0 }];
  if (n === 2) return [{ x: -260, y: 0 }, { x: 260, y: 0 }];
  // a ring: the radius grows with the count so neighbouring boxes never touch
  const r = Math.max(300, (n * (BOX_W + 60)) / (2 * Math.PI));
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: Math.round(Math.cos(a) * r * 1.35), y: Math.round(Math.sin(a) * r * 0.85) };
  });
}

/** The point where the line from a box centre towards `to` leaves the box, plus a small gap. Used so arrows end at the edge of a box. */
export function leavePoint(c: { x: number; y: number }, to: { x: number; y: number }, gap = 8): { x: number; y: number } {
  const dx = to.x - c.x, dy = to.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const sx = dx === 0 ? Infinity : (BOX_W / 2 + gap) / Math.abs(dx);
  const sy = dy === 0 ? Infinity : (BOX_H / 2 + gap) / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}
