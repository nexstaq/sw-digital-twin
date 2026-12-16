"use client";

import { FilePlus2, FileText } from "lucide-react";
import type { TwinGraph } from "@/lib/graph/types";
import type { FileChange } from "@/lib/live/files";
import { agentColor } from "@/lib/provenance/provenance";

function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}

/**
 * The file level of a change: each file an agent wrote to, who wrote it, how many times, and (for files inside a block) which
 * inner block it belongs to, which jumps there. `self` are files that belong to this very block and to no smaller one, which is
 * why drilling into a block that says "2 files edited" shows nothing new: the files are this block's own.
 */
export function ChangedFiles({ self, inside, graph, onJump, compact = false }: { self: FileChange[]; inside: FileChange[]; graph: TwinGraph; onJump?: (nodeId: string) => void; compact?: boolean }) {
  if (self.length + inside.length === 0) return null;
  const label = (id: string | null) => graph.nodes.find((n) => n.id === id)?.label;
  const row = (f: FileChange, where?: string) => {
    const Icon = f.created ? FilePlus2 : FileText;
    const inner = (
      <>
        <Icon size={12} className="mt-0.5 shrink-0" style={{ color: f.created ? "var(--color-added)" : "var(--color-accent)" }} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-ink" title={f.path}>{f.path}</span>
          <span className="flex flex-wrap items-center gap-x-2 text-[10.5px] text-ink-faint">
            {f.agents.map((a) => <span key={a.agent} className="inline-flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: agentColor(a.agent) }} aria-hidden />{a.agent} ×{a.writes}</span>)}
            <span>{f.created ? "created" : "edited"} · {ago(f.lastTs)}</span>
            {where && <span className="text-ink-dim">in {where}</span>}
          </span>
        </span>
      </>
    );
    return (
      <li key={f.path}>
        {onJump && f.nodeId ? <button type="button" onClick={() => onJump(f.nodeId!)} title="Show its block on the map" className="flex w-full items-start gap-1.5 rounded px-1 py-1 text-left hover:bg-raised">{inner}</button>
          : <div className="flex items-start gap-1.5 px-1 py-1">{inner}</div>}
      </li>
    );
  };
  return (
    <section aria-label="Changed files" className={compact ? "" : "mt-4"}>
      {self.length > 0 && (
        <>
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-dim">{compact ? "Edited in this block" : "Files edited in this block"}</h3>
          <p className="mb-1 text-[10.5px] text-ink-faint">{self.length === 1 ? "This file belongs" : "These files belong"} to this block itself, not to a smaller block inside it.</p>
          <ul className="space-y-0.5">{self.slice(0, 12).map((f) => row(f))}</ul>
        </>
      )}
      {inside.length > 0 && (
        <>
          <h3 className={`text-[11px] font-semibold uppercase tracking-wide text-ink-dim ${self.length ? "mt-2.5" : ""}`}>Files edited inside</h3>
          <ul className="mt-1 space-y-0.5">{inside.slice(0, 12).map((f) => row(f, label(f.nodeId)))}</ul>
        </>
      )}
      {self.length > 12 || inside.length > 12 ? <p className="mt-1 text-[10.5px] text-ink-faint">Showing the 12 most recent of each.</p> : null}
    </section>
  );
}
