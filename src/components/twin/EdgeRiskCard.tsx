"use client";

import { ShieldAlert, ShieldCheck, ShieldQuestion, X } from "lucide-react";
import { useState } from "react";
import type { TwinGraph } from "@/lib/graph/types";
import { EDGE_RULES, type EdgeLevel, type EdgeRisk } from "@/lib/security/edges";

export const LEVEL_COLOR: Record<EdgeLevel, string> = { high: "var(--color-failing)", medium: "var(--color-degraded)", low: "var(--color-nominal)", unknown: "var(--color-unknown)" };
export const LEVEL_WORD: Record<EdgeLevel, string> = { high: "High risk", medium: "Medium risk", low: "Low risk", unknown: "Not rated yet" };
const BOUNDARY: Record<EdgeRisk["boundary"], string> = { internet: "Reachable from the internet", "third-party": "Leaves your system", data: "Reaches stored data", pipeline: "Build and deploy pipeline", build: "Build-time dependency", internal: "Internal" };
const ICON = { high: ShieldAlert, medium: ShieldAlert, low: ShieldCheck, unknown: ShieldQuestion } as const;

/** L3: why one connection is rated the way it is, in plain words, with the rule book one click away. */
export function EdgeRiskCard({ risk, graph, edgeId, onClose }: { risk: EdgeRisk; graph: TwinGraph; edgeId: string; onClose: () => void }) {
  const [rules, setRules] = useState(false);
  const stored = graph.edges.find((x) => x.id === edgeId.split("~")[0]);
  // a drawn link can be one exact part of the stored edge (a service to one table): say that, with its own evidence
  const part = edgeId.includes("~") ? stored?.parts?.[Number(edgeId.split("~")[1])] : undefined;
  const e = stored && part ? { ...stored, from: part.from, to: part.to, kind: part.kind, label: part.label, evidence: part.evidence, inferred: part.inferred, reason: part.reason } : stored;
  const label = (id?: string) => graph.nodes.find((n) => n.id === id)?.label ?? id ?? "?";
  const Icon = ICON[risk.level];
  return (
    <div className="absolute bottom-14 left-1/2 z-20 w-80 -translate-x-1/2 rounded-xl border border-line bg-surface/95 p-3.5 text-xs shadow-xl backdrop-blur" role="dialog" aria-label="Connection security">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-ink">{label(e?.from)} → {label(e?.to)}</div>
          <div className="mt-0.5 text-ink-dim">{e?.kind.replace("_", " ")} · {BOUNDARY[risk.boundary]}</div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-ink-dim hover:bg-raised hover:text-ink"><X size={13} /></button>
      </div>
      {e?.evidence?.length ? (
        <div className="mt-2.5 rounded-md bg-raised px-2 py-1.5" data-testid="edge-evidence">
          <div className="flex items-center gap-1.5 font-medium text-ink">
            How we know{e.label ? ` · ${e.label}` : ""}
            {e.inferred && <span className="rounded bg-degraded/20 px-1 text-[10px] font-normal text-degraded">inferred</span>}
          </div>
          {e.inferred && e.reason && <div className="mt-0.5 text-ink-dim">{e.reason}</div>}
          <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-ink-dim">{e.evidence.map((ev) => <li key={`${ev.path}:${ev.lines}`} className="truncate" title={`${ev.path}${ev.lines ? `:${ev.lines}` : ""}`}>{ev.path}{ev.lines ? `:${ev.lines}` : ""}</li>)}</ul>
        </div>
      ) : null}
      <div className="mt-2.5 flex items-center gap-2" style={{ color: LEVEL_COLOR[risk.level] }}>
        <Icon size={16} aria-hidden /><span className="text-sm font-semibold">{LEVEL_WORD[risk.level]}</span>
        <span className="ml-auto font-mono text-ink-dim">{risk.score}/100</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-raised"><div className="h-full" style={{ width: `${Math.max(4, risk.score)}%`, backgroundColor: LEVEL_COLOR[risk.level] }} /></div>
      <ul className="mt-3 space-y-1.5">
        {risk.factors.map((f) => (
          <li key={f.id} className="flex gap-2 text-ink">
            <span className="mt-px w-8 shrink-0 text-right font-mono text-ink-faint">{f.weight ? `+${f.weight}` : "·"}</span><span>{f.text}</span>
          </li>
        ))}
      </ul>
      {!risk.complete && <div className="mt-2.5 rounded-md bg-raised px-2 py-1.5 text-ink-dim">Based on the shape of the system only. Run a security scan (and commit) for a full rating.</div>}
      <button type="button" onClick={() => setRules((v) => !v)} className="mt-2.5 text-accent hover:underline" aria-expanded={rules}>{rules ? "Hide" : "How is this rated?"}</button>
      {rules && <ul className="mt-1.5 space-y-1 text-ink-dim">{EDGE_RULES.map((r) => <li key={r.id} className="flex gap-2"><span className="w-14 shrink-0 text-right font-mono text-ink-faint">{r.weight}</span><span>{r.text}</span></li>)}<li className="pt-1 text-ink-faint">A score of 45 or more is high, 20 or more is medium. It orders attention; it never changes a finding&apos;s severity or the safety score.</li></ul>}
    </div>
  );
}
