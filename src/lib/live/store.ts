import { poke } from "@/lib/github/bus";
import { cleanPath, LIVE_RETAIN_MS, type LiveEvent, type LiveEventInput } from "./events";

/**
 * Live agent events are ephemeral by design (the last 30 minutes, at most MAX per repo), so they live in memory and
 * never touch the persisted findings. Like the webhook bus this is per server instance: fine for a local machine,
 * and the same Vercel Queues / Redis seam as docs/BACKLOG.md B2 when the app is deployed across instances.
 */
const MAX = 500;
const g = globalThis as unknown as { __twinLive?: Map<string, { seq: number; events: LiveEvent[] }> };
const repos: Map<string, { seq: number; events: LiveEvent[] }> = (g.__twinLive ??= new Map());

export function pushLive(repo: string, input: LiveEventInput, now = Date.now()): LiveEvent {
  const key = repo.toLowerCase();
  const bucket = repos.get(key) ?? { seq: 0, events: [] };
  repos.set(key, bucket);
  const { path, ...rest } = input;
  const ev: LiveEvent = { ...rest, path: cleanPath(path), seq: ++bucket.seq, ts: now };
  bucket.events.push(ev);
  const floor = now - LIVE_RETAIN_MS;
  while (bucket.events.length > MAX || (bucket.events[0] && bucket.events[0].ts < floor)) bucket.events.shift();
  poke(`live:${key}`);
  return ev;
}

export const liveEvents = (repo: string, now = Date.now(), afterSeq = 0): LiveEvent[] =>
  (repos.get(repo.toLowerCase())?.events ?? []).filter((e) => e.ts >= now - LIVE_RETAIN_MS && e.seq > afterSeq);

export const resetLive = () => repos.clear();
