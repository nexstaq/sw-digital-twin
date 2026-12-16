"use client";

import { Eye, Link2, Pencil, Plus, type LucideIcon } from "lucide-react";
import type { ChangeEntry } from "@/lib/live/changes";
import type { EdgeRisk } from "@/lib/security/edges";
import { LEVEL_COLOR, LEVEL_WORD } from "./EdgeRiskCard";

const ICON: Record<ChangeEntry["kind"], LucideIcon> = { added: Plus, edited: Pencil, linked: Link2 };
const VERB: Record<ChangeEntry["kind"], string> = { added: "added", edited: "edited", linked: "linked" };

function ago(ts: number, now = Date.now()): string {
  if (!ts) return "uncommitted";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

/**
 * L2: what is changing right now, in plain words, newest first. Clicking an entry flies the map to the block (opening
 * every level above it), so a change two levels down is one click away. Follow mode does that for you.
 */
export function ChangeFeed({ feed, onJump, follow, onFollow, risks }: { feed: ChangeEntry[]; onJump: (nodeId: string) => void; follow: boolean; onFollow: (on: boolean) => void; risks?: Map<string, EdgeRisk> }) {
  return (
    <div className="pointer-events-auto mt-2 border-t border-line pt-2">
      <div className="flex items-center justify-between gap-2 text-ink-dim">
        <span>What&apos;s changing</span>
        <button type="button" onClick={() => onFollow(!follow)} aria-pressed={follow} title="Follow mode: the map flies to whatever an agent is working on"
          className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 ${follow ? "border-accent bg-accent/15 text-accent" : "border-line text-ink-dim hover:text-ink"}`}>
          <Eye size={11} aria-hidden /> Follow {follow ? "on" : "off"}
        </button>
      </div>
      {feed.length === 0 ? (
        <div className="mt-1 text-ink-faint">Nothing yet. New blocks, links and edits appear here as an agent works.</div>
      ) : (
        <ul className="mt-1.5 max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
          {feed.map((e) => {
            const Icon = ICON[e.kind];
            return (
              <li key={e.id}>
                <button type="button" onClick={() => onJump(e.nodeId)} title="Show on the map" className="flex w-full items-start gap-1.5 rounded-md px-1 py-1 text-left hover:bg-raised">
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-void" style={{ backgroundColor: e.kind === "edited" ? "var(--color-accent)" : "var(--color-added)" }}><Icon size={10} strokeWidth={2.6} aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-ink"><span className="min-w-0 truncate"><span className="text-ink-dim">{VERB[e.kind]} </span>{e.label}</span>{e.edgeId && risks?.get(e.edgeId) && <span className="shrink-0 rounded-full border px-1.5 text-[9.5px] font-semibold" style={{ color: LEVEL_COLOR[risks.get(e.edgeId)!.level], borderColor: LEVEL_COLOR[risks.get(e.edgeId)!.level] }} title="How secure this new link is. Click it on the map for the why.">{LEVEL_WORD[risks.get(e.edgeId)!.level]}</span>}</span>
                    <span className="block truncate text-[10.5px] text-ink-faint">{[e.agent && `by ${e.agent}`, e.files ? `${e.files} file${e.files === 1 ? "" : "s"}` : null, ago(e.ts)].filter(Boolean).join(" · ")}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
