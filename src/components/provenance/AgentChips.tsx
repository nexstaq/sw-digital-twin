"use client";

import { agentColor, type AgentShare } from "@/lib/provenance/provenance";

/** Who wrote to a block: one pill per agent (most writes first), capped at `max`, then "+N". */
export function AgentChips({ agents, max = 3 }: { agents: AgentShare[]; max?: number }) {
  if (agents.length === 0) return null;
  const shown = agents.slice(0, Math.max(1, max));
  const more = agents.length - shown.length;
  return (
    <div role="list" aria-label="Agents that wrote here" className="flex flex-wrap items-center gap-1 text-[10px]">
      {shown.map((a) => (
        <span key={a.agent} role="listitem" title={`${a.agent} wrote ${a.writes} ${a.writes === 1 ? "time" : "times"} here`}
          className="inline-flex max-w-[110px] items-center gap-1 rounded-full border border-line bg-surface px-1.5 py-px text-ink-dim">
          <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: agentColor(a.agent) }} />
          <span className="truncate">{a.agent}</span>
          <span className="shrink-0 tabular-nums text-ink-faint">{a.writes}</span>
        </span>
      ))}
      {more > 0 && (
        <span role="listitem" title={`${more} more ${more === 1 ? "agent" : "agents"}`} className="rounded-full border border-line bg-surface px-1.5 py-px text-ink-faint">+{more}</span>
      )}
    </div>
  );
}
