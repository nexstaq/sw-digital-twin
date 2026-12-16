"use client";

import { useEffect, useMemo, useState } from "react";
import type { TwinGraph } from "@/lib/graph/types";
import { draftBlocks, draftMarks, liveMarks, rosterFrom, withDrafts, type AgentRow, type DraftBlock, type LiveEvent } from "@/lib/live/events";
import { fileChanges, type FileChange } from "@/lib/live/files";
import { changeFeed, changeSummary, type ChangeEntry, type NodeChange } from "@/lib/live/changes";
import { EMPTY_GHOST, mergeGhosts, type Ghost } from "@/lib/live/ghost";
import { eventsAt } from "@/lib/live/recording";
import type { OverlayMark } from "@/lib/security/overlay";

type Msg = { type: "ghost"; ghost: Ghost; enabled: boolean; error?: string } | { type: "history"; events: LiveEvent[] } | { type: "events"; events: LiveEvent[] } | { type: "tick" } | { type: "error"; message: string; fatal?: boolean };
const RECHECK_MS = 3_000; // lets "working" fade to "idle" and marks fade out even when nothing new arrives
const WINDOW_MS = 2 * 60_000;
const FEED_WINDOW_MS = 10 * 60_000; // how long an edit stays in the change feed (an uncommitted block stays until it is committed)

/** Phase 4: show a recorded session as it stood at time `t` instead of the live feed. */
export interface Replay { events: LiveEvent[]; t: number }

export interface GhostStatus { enabled: boolean; error?: string; nodes: number; edges: number }

/**
 * Subscribes to /api/live/stream (L0): who is working right now, and which map blocks they are editing. Maintainers only.
 * `graph` is the scanned map with two display-only layers on it (both `provisional`, never part of a verdict):
 *  1. ghosts (L1, local mode): real blocks and links found by analysing the working tree, a few seconds after a write;
 *  2. drafts (L1): a dashed placeholder per new folder, from the written paths alone, instant, for what the analysis has not caught up with.
 * A draft disappears on its own once a ghost (or a scan) cites a file in its folder.
 */
export function useLiveAgents(enabled: boolean, repo: string, scanned: TwinGraph, replay: Replay | null = null): { roster: AgentRow[]; marks: Map<string, OverlayMark>; drafts: DraftBlock[]; connected: boolean; graph: TwinGraph; events: LiveEvent[]; files: FileChange[]; ghost: GhostStatus; feed: ChangeEntry[]; changes: Map<string, NodeChange> } {
  const [liveEvents, setEvents] = useState<LiveEvent[]>([]);
  const replaying = replay !== null;
  const now = replay?.t; // undefined when live: each derivation then reads the clock itself, on the tick
  const events = useMemo(() => (replay ? eventsAt(replay.events, replay.t) : liveEvents), [replay, liveEvents]);
  const [connected, setConnected] = useState(false);
  const [ghost, setGhost] = useState<{ ghost: Ghost; enabled: boolean; error?: string }>({ ghost: EMPTY_GHOST, enabled: false });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled || replaying) return;
    const es = new EventSource(`/api/live/stream?repo=${encodeURIComponent(repo)}`);
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as Msg;
      if (ev.type === "history") { setEvents(ev.events); setConnected(true); }
      else if (ev.type === "events") setEvents((prev) => [...prev, ...ev.events].slice(-500));
      else if (ev.type === "ghost") { setGhost({ ghost: ev.ghost, enabled: ev.enabled, error: ev.error }); setConnected(true); }
      else if (ev.type === "tick") setConnected(true);
      else if (ev.fatal) { setConnected(false); es.close(); }
    };
    es.onerror = () => setConnected(false); // EventSource reconnects by itself; the server ends sessions periodically
    const t = setInterval(() => setTick((n) => n + 1), RECHECK_MS);
    return () => { clearInterval(t); es.close(); };
  }, [enabled, repo, replaying]);

  /* `tick` forces a recompute on its own timer, since both derivations read the clock */
  /* eslint-disable react-hooks/exhaustive-deps */
  const roster = useMemo(() => (enabled ? rosterFrom(events, now) : []), [enabled, events, tick, now]);
  const ghosted = useMemo(() => (enabled && !replaying ? mergeGhosts(scanned, ghost.ghost) : scanned), [enabled, replaying, scanned, ghost.ghost]);
  const marks = useMemo(() => (enabled ? liveMarks(events, ghosted, WINDOW_MS, now) : new Map<string, OverlayMark>()), [enabled, events, ghosted, tick, now]);
  const drafts = useMemo(() => (enabled ? draftBlocks(events, ghosted, WINDOW_MS, now) : []), [enabled, events, ghosted, tick, now]);
  const allMarks = useMemo(() => new Map([...marks, ...draftMarks(drafts, WINDOW_MS, now)]), [marks, drafts, tick, now]);
  /* eslint-enable react-hooks/exhaustive-deps */
  const graph = useMemo(() => withDrafts(ghosted, drafts), [ghosted, drafts]);
  const status = useMemo(() => ({ enabled: ghost.enabled, error: ghost.error, nodes: ghosted.nodes.filter((n) => n.provisional).length, edges: ghosted.edges.filter((e) => e.provisional).length }), [ghost.enabled, ghost.error, ghosted]);
  const feed = useMemo(() => (enabled ? changeFeed(events, graph, FEED_WINDOW_MS, now) : []), [enabled, events, graph, tick, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = useMemo(() => (enabled ? fileChanges(events, graph, 60 * 60_000, now) : []), [enabled, events, graph, now, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const changes = useMemo(() => changeSummary(feed, graph, files), [feed, graph, files]);
  return { roster, marks: allMarks, drafts, connected, graph, events, files, ghost: status, feed, changes };
}
