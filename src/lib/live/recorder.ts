import { persist } from "@/lib/persist";
import type { LiveEvent } from "./events";
import { appendToRecording, keepRecent, type Recording } from "./recording";

const FLUSH_EVERY = 25;
const g = globalThis as unknown as { __twinRec?: Map<string, Recording> };
const open: Map<string, Recording> = (g.__twinRec ??= new Map());
const key = (repo: string, session: string) => `${repo.toLowerCase()}\u0000${session}`;

/** Called for every accepted live event. Keeps the session's recording in memory and saves it at its end and every few events, so a crashed session is not lost. */
export function record(repo: string, ev: LiveEvent): void {
  const k = key(repo, ev.session);
  const rec = appendToRecording(open.get(k), repo.toLowerCase(), ev);
  open.set(k, rec);
  if (ev.kind === "session_end" || rec.events.length % FLUSH_EVERY === 0) void persist().putRecording(repo.toLowerCase(), rec).catch(() => { /* a failed save must never fail the hook */ });
  if (ev.kind === "session_end") open.delete(k);
}

/** Saved recordings plus sessions still in progress (the in-memory copy is newer), newest first. */
export async function recordingsFor(repo: string): Promise<Recording[]> {
  const r = repo.toLowerCase();
  const byId = new Map((await persist().listRecordings(r)).map((x) => [x.id, x]));
  for (const [k, rec] of open) if (k.startsWith(`${r}\u0000`)) byId.set(rec.id, rec);
  return keepRecent([...byId.values()]);
}

export const resetRecorder = () => open.clear();
