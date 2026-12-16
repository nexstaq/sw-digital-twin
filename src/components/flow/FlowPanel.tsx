"use client";

import { useMemo, useState } from "react";
import type { TwinGraph } from "@/lib/graph/types";
import type { LiveEvent } from "@/lib/live/events";
import { buildFlow } from "@/lib/flow/timeline";
import { FlowLanes } from "./FlowLanes";

const WINDOWS: { label: string; ms?: number }[] = [
  { label: "All" },
  { label: "Last 5 min", ms: 5 * 60_000 },
  { label: "Last 1 min", ms: 60_000 },
];

const LEGEND = [
  { label: "written", color: "var(--color-accent)" },
  { label: "created", color: "var(--color-added)" },
  { label: "read", color: "var(--color-ink-faint)" },
  { label: "command", color: "var(--color-degraded)" },
];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function FlowPanel({ events, graph, cursor, onJump, onClose }: { events: LiveEvent[]; graph: TwinGraph; cursor?: number; onJump: (nodeId: string) => void; onClose: () => void }) {
  const [win, setWin] = useState(0);
  const model = useMemo(() => buildFlow(events, graph), [events, graph]);

  let writes = 0, reads = 0, runs = 0;
  for (const lane of model.lanes) for (const m of lane.marks) {
    if (m.kind === "write") writes++;
    else if (m.kind === "read") reads++;
    else if (m.kind === "run") runs++;
  }
  const summary = `${plural(model.lanes.length, "agent")} · ${plural(writes, "write")} · ${plural(reads, "read")} · ${plural(runs, "command")}`;

  return (
    <div className="pointer-events-auto absolute bottom-12 left-[19.5rem] right-4 z-20 rounded-xl border border-line bg-surface/95 p-3 text-xs backdrop-blur">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <span className="font-semibold text-ink">Build flow</span>
          <span className="ml-2 text-ink-faint">one lane per agent · time runs left to right</span>
        </div>
        <div className="flex overflow-hidden rounded-md border border-line" role="group" aria-label="Time window">
          {WINDOWS.map((w, i) => (
            <button key={w.label} type="button" aria-pressed={win === i} onClick={() => setWin(i)}
              className={`px-2 py-1 ${win === i ? "bg-accent/15 text-ink" : "text-ink-faint hover:text-ink"}`}>{w.label}</button>
          ))}
        </div>
        <button type="button" aria-label="Close build flow" onClick={onClose} className="rounded px-1.5 py-0.5 text-ink-faint hover:text-ink">✕</button>
      </div>
      {model.lanes.length === 0 ? (
        <p className="py-3 text-ink-faint">No agent activity yet. Start working in Claude Code and the lanes appear here.</p>
      ) : (
        <>
          <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="text-ink">{summary}</span>
            <span className="flex flex-wrap items-center gap-x-3 text-ink-faint">
              {LEGEND.map((l) => (
                <span key={l.label} className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: l.color }} />{l.label}
                </span>
              ))}
            </span>
          </div>
          <div className="max-h-64 overflow-y-auto">
            <FlowLanes model={model} cursor={cursor} onJump={onJump} windowMs={WINDOWS[win].ms} />
          </div>
        </>
      )}
    </div>
  );
}
