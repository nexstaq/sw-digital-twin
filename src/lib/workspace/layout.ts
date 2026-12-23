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
export function leavePoint(c: { x: number; y: number }, to: { x: number; y: number }, gap = 8, w = BOX_W, h = BOX_H): { x: number; y: number } {
  const dx = to.x - c.x, dy = to.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const sx = dx === 0 ? Infinity : (w / 2 + gap) / Math.abs(dx);
  const sy = dy === 0 ? Infinity : (h / 2 + gap) / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

export const STEP_W = 250;
export const STEP_H = 112;

/**
 * Steps of a process in columns by how far they are from the start (the longest path to them), so arrows mostly run left to right.
 * A loop is cut where it closes rather than followed forever. Centres, in pixels.
 */
export function layoutLayers(ids: string[], edges: { from: string; to: string }[], gapX = STEP_W + 210, gapY = STEP_H + 70): Map<string, { x: number; y: number }> {
  const n = ids.length;
  const depth = new Map<string, number>(ids.map((i) => [i, 0] as const));
  const valid = edges.filter((e) => depth.has(e.from) && depth.has(e.to) && e.from !== e.to);
  for (let pass = 0; pass < n; pass++) {
    let changed = false;
    for (const e of valid) {
      const next = depth.get(e.from)! + 1;
      if (next < n && next > depth.get(e.to)!) { depth.set(e.to, next); changed = true; }
    }
    if (!changed) break;
  }
  const cols = new Map<number, string[]>();
  for (const id of ids) { const d = depth.get(id)!; cols.set(d, [...(cols.get(d) ?? []), id]); }
  const out = new Map<string, { x: number; y: number }>();
  for (const [d, members] of cols) members.forEach((id, i) => out.set(id, { x: d * gapX, y: Math.round((i - (members.length - 1) / 2) * gapY) }));
  return out;
}
