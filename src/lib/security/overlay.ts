import type { TriageEvent } from "./activity";

/** "working" (L0) is present tense: an agent is editing this block right now, before anything is pushed or scanned. */
export type Verdict = "clean" | "review" | "at-risk" | "working";

export interface OverlayMark {
  verdict: Verdict;
  /** 0 = just happened, 1 = at the edge of the window (about to fade out entirely) */
  age: number;
}

/**
 * A PR's scan is speculative (nothing merged yet), so it always reads as "review" regardless of what it found. A
 * push is a real outcome: new findings make it "at-risk", otherwise ("fixed" or "nothing changed") it is "clean".
 */
export function verdictFor(e: TriageEvent): Verdict {
  if (e.kind === "pull_request") return "review";
  return e.newIds.length > 0 ? "at-risk" : "clean";
}

/**
 * Which map nodes still glow, and how far into their fade-out they are. Only events inside `windowMs` count; a node
 * touched by more than one keeps its most recent verdict. Pure, so the map, a test, and a future replay can all
 * call it the same way.
 */
export function marksFrom(events: readonly TriageEvent[], windowMs: number, now = Date.now()): Map<string, OverlayMark> {
  const latest = new Map<string, { verdict: Verdict; ts: number }>();
  for (const e of events) {
    const age = now - e.ts;
    if (age < 0 || age > windowMs) continue;
    const verdict = verdictFor(e);
    for (const id of e.affectedNodes) {
      const cur = latest.get(id);
      if (!cur || e.ts > cur.ts) latest.set(id, { verdict, ts: e.ts });
    }
  }
  return new Map([...latest].map(([id, v]) => [id, { verdict: v.verdict, age: (now - v.ts) / windowMs }]));
}

const VERDICT_RANK: Record<Verdict, number> = { working: 3, "at-risk": 2, review: 1, clean: 0 };

/**
 * A touched block is usually deep in the tree (a route, a file); at whatever drill level is open, its ancestors
 * should glow too, the same way an "impact" highlight already climbs ancestry so a deep node's state is visible
 * from the top. When two descendants disagree, the worse verdict wins; a tie goes to whichever is fresher.
 */
export function propagateToAncestors(marks: ReadonlyMap<string, OverlayMark>, ancestorsOf: (id: string) => string[]): Map<string, OverlayMark> {
  const merged = new Map<string, OverlayMark>();
  const consider = (id: string, mark: OverlayMark) => {
    const cur = merged.get(id);
    if (!cur || VERDICT_RANK[mark.verdict] > VERDICT_RANK[cur.verdict] || (VERDICT_RANK[mark.verdict] === VERDICT_RANK[cur.verdict] && mark.age < cur.age)) merged.set(id, mark);
  };
  for (const [id, mark] of marks) { consider(id, mark); for (const a of ancestorsOf(id)) consider(a, mark); }
  return merged;
}
