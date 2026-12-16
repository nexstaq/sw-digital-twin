"use client";

import { collapseRuns, runsLabel } from "@/lib/live/narrate";
import type { OpLine } from "@/lib/broadcast/operations";
import { agentColor } from "@/lib/provenance/provenance";

function Row({ line, count }: { line: OpLine; count: number }) {
  const color = agentColor(line.agent);
  const body = (
    <>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />
      <span className="shrink-0 font-medium" style={{ color }}>{line.agent}</span>
      <span className="shrink-0 text-ink-dim">{runsLabel(line.verb, count)}</span>
      {line.target && <span className="min-w-0 truncate font-mono text-ink">{line.target}</span>}
    </>
  );
  return body;
}

/** Live operations: every thing an agent does, newest first. Rows tied to a map block jump to it. */
export function OperationsTicker({ lines, onJump }: { lines: OpLine[]; onJump: (nodeId: string) => void }) {
  return (
    <div className="pointer-events-auto mt-2 border-t border-line pt-2">
      <div className="flex items-center gap-1.5 text-ink-dim">
        <span className="relative flex h-2 w-2" aria-hidden>
          <span className="pulse-ring absolute inline-flex h-full w-full rounded-full bg-accent" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
        </span>
        <span>Live operations</span>
      </div>
      {lines.length === 0 ? (
        <div className="mt-1 text-ink-faint">Waiting for an agent to do something.</div>
      ) : (
        <ul className="mt-1.5 max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
          {collapseRuns(lines).map(({ line: l, count }) => (
            <li key={l.id} className="change-in rounded-md">
              {l.nodeId ? (
                <button type="button" onClick={() => onJump(l.nodeId!)} title="Show on the map" className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-raised">
                  <Row line={l} count={count} />
                </button>
              ) : (
                <div className="flex items-center gap-1.5 px-1 py-0.5"><Row line={l} count={count} /></div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
