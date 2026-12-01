"use client";

import { useEffect, useState } from "react";
import type { TriageEvent } from "@/lib/security/activity";

export type FeedState = { kind: "connecting" } | { kind: "live" } | { kind: "retrying"; message: string } | { kind: "unavailable"; message: string };

type Msg = { type: "history"; events: TriageEvent[] } | { type: "event"; event: TriageEvent } | { type: "tick" } | { type: "error"; message: string; fatal?: boolean };

/** Subscribes to /api/security/triage/stream: the stored history first, then every new incremental-scan event, live. */
export function useTriageFeed(enabled: boolean, repo: string, onEvent?: (event: TriageEvent) => void): { events: TriageEvent[]; state: FeedState } {
  const [events, setEvents] = useState<TriageEvent[]>([]);
  const [state, setState] = useState<FeedState>({ kind: "connecting" });

  useEffect(() => {
    if (!enabled) return;
    const url = `/api/security/triage/stream?repo=${encodeURIComponent(repo)}`;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let tries = 0;

    const open = () => {
      es = new EventSource(url);
      es.onmessage = (m) => {
        tries = 0;
        const ev = JSON.parse(m.data) as Msg;
        if (ev.type === "history") { setEvents(ev.events); setState({ kind: "live" }); }
        else if (ev.type === "event") { setEvents((prev) => [...prev, ev.event]); setState({ kind: "live" }); onEvent?.(ev.event); }
        else if (ev.type === "tick") setState({ kind: "live" });
        else if (ev.fatal) { setState({ kind: "unavailable", message: ev.message }); es?.close(); }
        else setState({ kind: "retrying", message: ev.message });
      };
      // The server ends sessions periodically and EventSource reconnects by itself. It only gives up (CLOSED) on a
      // non-200 reply and hides why, so ask once for the reason and retry unless the answer is final.
      es.onerror = () => {
        if (es?.readyState !== EventSource.CLOSED) return;
        es.close();
        void why().then((reason) => {
          if (gone) return;
          if (reason.fatal) { setState({ kind: "unavailable", message: reason.message }); return; }
          setState({ kind: "retrying", message: reason.message });
          timer = setTimeout(open, Math.min(30_000, 2_000 * 2 ** tries++));
        });
      };
    };

    const why = async (): Promise<{ fatal: boolean; message: string }> => {
      try {
        const r = await fetch(url, { headers: { accept: "text/event-stream" } });
        const text = r.body ? await readFirst(r) : "";
        const ev = text ? (JSON.parse(text) as Msg) : null;
        if (ev && ev.type === "error") return { fatal: !!ev.fatal || r.status === 401 || r.status === 403 || r.status === 404, message: ev.message };
        return { fatal: false, message: `Reconnecting (HTTP ${r.status})…` };
      } catch { return { fatal: false, message: "Network hiccup. Reconnecting…" }; }
    };

    open();
    return () => { gone = true; clearTimeout(timer); es?.close(); };
  }, [enabled, repo, onEvent]);

  return { events, state };
}

/** First `data:` line of an event stream, then hang up. */
async function readFirst(r: Response): Promise<string> {
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    while (!buf.includes("\n\n")) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); }
  } finally { void reader.cancel(); }
  return buf.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim() ?? "";
}
