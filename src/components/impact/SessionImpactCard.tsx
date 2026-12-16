"use client";

import { useState } from "react";
import { ClipboardCopy, Check, Gauge } from "lucide-react";
import { impactMarkdown, type SessionImpact } from "@/lib/impact/impact";
import { LEVEL_COLOR, LEVEL_WORD } from "../twin/EdgeRiskCard";

const mins = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };

/**
 * Session impact: the one-glance answer to "what did this build do to my system, and is any of it risky?". The same numbers
 * the map shows, gathered in one place; each line flies to its block. Live it covers the last 30 minutes of agent work;
 * during a replay it covers the session up to the scrubber, so it grows as you play.
 */
export function SessionImpactCard({ impact, onJump, replaying }: { impact: SessionImpact; onJump: (nodeId: string) => void; replaying: boolean }) {
  const [copied, setCopied] = useState(false);
  if (impact.filesWritten === 0) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(impactMarkdown(impact)); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked: nothing to do */ }
  };
  const newBlocks = impact.blocks.filter((b) => b.isNew).length;
  return (
    <div className="pointer-events-auto mt-2 border-t border-line pt-2" role="region" aria-label="Session impact">
      <div className="flex items-center justify-between gap-2 text-ink-dim">
        <span className="flex items-center gap-1.5"><Gauge size={12} aria-hidden /> {replaying ? "Impact so far" : "Session impact"}</span>
        <button type="button" onClick={() => void copy()} title="Copy a summary to paste into a pull request" className="flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-ink-dim hover:text-ink">
          {copied ? <Check size={11} aria-hidden /> : <ClipboardCopy size={11} aria-hidden />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-center">
        <Stat n={impact.blocks.length} label="blocks touched" />
        <Stat n={newBlocks} label="new" color="var(--color-added)" />
        <Stat n={impact.links.length} label="new links" color={impact.worst ? LEVEL_COLOR[impact.worst.level] : undefined} />
      </div>
      <p className="mt-1.5 text-ink-dim">{impact.headline}</p>
      {impact.links.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {impact.links.slice(0, 4).map((l) => (
            <li key={l.edgeId}>
              <button type="button" onClick={() => onJump(l.nodeId)} className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-raised">
                <span className="min-w-0 flex-1 truncate text-ink">{l.label}</span>
                <span className="shrink-0 rounded-full border px-1.5 text-[9.5px] font-semibold" style={{ color: LEVEL_COLOR[l.level], borderColor: LEVEL_COLOR[l.level] }}>{LEVEL_WORD[l.level]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 text-ink-faint">{mins(impact.durationMs)} · {impact.agents.join(", ")}</div>
    </div>
  );
}

function Stat({ n, label, color }: { n: number; label: string; color?: string }) {
  return (
    <div className="rounded-md bg-raised px-1 py-1">
      <div className="text-base font-semibold tabular-nums" style={{ color: n > 0 ? color ?? "var(--color-ink)" : "var(--color-ink-faint)" }}>{n}</div>
      <div className="text-[9.5px] text-ink-faint">{label}</div>
    </div>
  );
}
