import type { LiveEvent } from "./events";

/**
 * Phase 4: a recorded build session. A recording is nothing but the session's own live events (already free of file
 * contents and prompts), so replaying it runs the SAME pure derivations as the live view (roster, marks, drafts, change
 * feed) with the clock set to the scrubber's time instead of Date.now(). Ghosts (the analysed working tree) are not recorded.
 */
export interface Recording { id: string; repo: string; startedAt: number; endedAt: number; ended: boolean; events: LiveEvent[] }
export interface RecordingMeta { id: string; startedAt: number; endedAt: number; ended: boolean; events: number; agents: string[]; writes: number }

export const MAX_REC_EVENTS = 3000;
export const MAX_RECORDINGS = 20;

export function appendToRecording(rec: Recording | undefined, repo: string, ev: LiveEvent): Recording {
  const base: Recording = rec ?? { id: ev.session, repo, startedAt: ev.ts, endedAt: ev.ts, ended: false, events: [] };
  const events = base.events.length >= MAX_REC_EVENTS ? base.events : [...base.events, ev]; // a runaway session stops growing, it never evicts its start
  return { ...base, events, endedAt: Math.max(base.endedAt, ev.ts), ended: base.ended || ev.kind === "session_end" };
}

export function metaOf(r: Recording): RecordingMeta {
  const agents = [...new Set(r.events.map((e) => e.agent ?? "main"))];
  const writes = r.events.filter((e) => e.kind === "tool" && (e.op === "write" || e.op === "edit")).length;
  return { id: r.id, startedAt: r.startedAt, endedAt: r.endedAt, ended: r.ended, events: r.events.length, agents, writes };
}

/** Events as they were known at time `t`. */
export const eventsAt = (events: readonly LiveEvent[], t: number): LiveEvent[] => events.filter((e) => e.ts <= t);

/** Newest first, capped, so storage stays bounded. */
export const keepRecent = (recs: readonly Recording[]): Recording[] => [...recs].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_RECORDINGS);
