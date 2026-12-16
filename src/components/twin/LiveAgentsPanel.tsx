"use client";

import { Bot, Radio } from "lucide-react";
import { agentColor } from "@/lib/provenance/provenance";
import { ConnectClaude } from "./ConnectClaude";
import { groupRoster } from "@/lib/live/narrate";
import type { AgentRow } from "@/lib/live/events";
import type { GhostStatus } from "./useLiveAgents";

const DOT: Record<AgentRow["state"], string> = { working: "bg-accent", idle: "bg-ink-faint", done: "bg-nominal" };
const LABEL: Record<AgentRow["state"], string> = { working: "working", idle: "idle", done: "finished" };

/** L0: the agents working on this repo right now, from the local Claude Code hook. Empty until a hook has reported. */
export function LiveAgentsPanel({ roster, connected, ghost, repo }: { roster: AgentRow[]; connected: boolean; ghost: GhostStatus; repo: string }) {
  return (
    <div className="mt-2 border-t border-line pt-2" aria-live="polite">
      <div className="flex items-center gap-1.5 text-ink-dim"><Radio size={12} aria-hidden /> Live agents {!connected && <span className="text-ink-faint">(not connected)</span>}</div>
      {roster.length === 0 ? (
        <div className="mt-1 text-ink-faint">No agent has reported yet. See docs/LIVE.md to turn on the hook.</div>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {groupRoster(roster).slice(0, 8).map((a) => (
            <li key={`${a.name}:${a.state}:${a.purpose ?? ""}`}>
              <div className="flex items-center gap-1.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[a.state]}`} aria-hidden />
              <Bot size={11} className="shrink-0" style={{ color: agentColor(a.name) }} aria-hidden />
              <span className="shrink-0 font-medium" style={{ color: agentColor(a.name) }}>{a.name}{a.count > 1 ? ` ×${a.count}` : ""}</span>
              <span className="shrink-0 text-ink-faint">{LABEL[a.state]}</span>
              {a.lastPath && !a.purpose && <span className="min-w-0 truncate font-mono text-ink-dim" title={a.lastPath}>{a.lastTool} {a.lastPath}</span>}
              </div>
              {a.purpose && <div className="ml-[1.35rem] truncate text-[10.5px] text-ink-dim" title={`Started to: ${a.purpose}${a.lastPath ? `\nNow: ${a.lastTool} ${a.lastPath}` : ""}`}>{a.purpose}</div>}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1.5 text-ink-faint">
        {!ghost.enabled ? "New-block preview is off (set TWIN_LOCAL_REPO, see docs/LIVE.md)." : ghost.error ? `New-block preview failed: ${ghost.error}` : ghost.nodes + ghost.edges === 0 ? "No uncommitted blocks or links yet." : `${ghost.nodes} new block${ghost.nodes === 1 ? "" : "s"} and ${ghost.edges} new link${ghost.edges === 1 ? "" : "s"} in your working tree (dashed).`}
      </div>
      <ConnectClaude repo={repo} />
    </div>
  );
}
