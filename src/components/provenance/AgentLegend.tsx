"use client";

import { agentColor } from "@/lib/provenance/provenance";

/** Decodes agent colours on the map: a dot and a name per distinct agent currently working. Hidden for fewer than two. */
export function AgentLegend({ agents }: { agents: string[] }) {
  const names = [...new Set(agents)];
  if (names.length < 2) return null;
  return (
    <div role="list" aria-label="Agent colours" className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-ink-dim">
      {names.map((n) => (
        <span key={n} role="listitem" title={n} className="inline-flex max-w-[120px] items-center gap-1">
          <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: agentColor(n) }} />
          <span className="truncate">{n}</span>
        </span>
      ))}
    </div>
  );
}
