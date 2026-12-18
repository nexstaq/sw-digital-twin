"use client";

import { Route, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { observeFlow, type ObservedLink, type StepState } from "@/lib/flows/observed";
import type { Flow, TwinGraph } from "@/lib/graph/types";

/** Pick a named flow: its path lights up on the map with numbered steps, and each step says how we know. */
export function FlowPicker({ graph, flows, activeId, onPick }: { graph: TwinGraph; flows: Flow[]; activeId: string | null; onPick: (f: Flow | null) => void }) {
  const [open, setOpen] = useState(false);
  // what the telemetry has seen lately; absent for people without access and for repos that send nothing
  const [obs, setObs] = useState<{ links: ObservedLink[]; services: Record<string, string>; hours: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`/api/observed?repo=${encodeURIComponent(graph.repo)}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (alive) setObs(j); }).catch(() => { if (alive) setObs(null); });
    void load();
    const t = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, [graph.repo]);
  const observation = (f: Flow) => observeFlow(f, graph, obs?.links ?? [], obs?.services);
  const active = flows.find((f) => f.id === activeId) ?? null;
  const activeObs = useMemo(() => (active ? observeFlow(active, graph, obs?.links ?? [], obs?.services) : null), [active, graph, obs]);
  const hours = obs?.hours ?? 24;
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div className="pointer-events-auto absolute bottom-14 right-3 z-20 w-72 rounded-xl border border-line bg-surface/95 p-2.5 text-xs shadow-xl backdrop-blur" data-testid="flow-picker">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 text-left text-ink">
        <Route size={14} className="text-accent" aria-hidden />
        <span className="font-medium">{active ? active.name : `Flows (${flows.length})`}</span>
        <span className="ml-auto text-ink-dim">{open ? "Hide" : active ? "Change" : "Show"}</span>
      </button>
      {open && (
        <ul className="mt-2 max-h-60 space-y-0.5 overflow-y-auto">
          {flows.map((f) => (
            <li key={f.id}>
              <button type="button" onClick={() => { onPick(f); setOpen(false); }} className={`w-full rounded-md px-2 py-1.5 text-left hover:bg-raised ${f.id === activeId ? "bg-raised text-ink" : "text-ink-dim"}`}>
                <div className="truncate text-ink">{f.name}</div>
                <div className="text-[11px] text-ink-faint">{f.source === "declared" ? "declared in .twin/flows.yml" : "found in the code"} · {f.steps.length} steps{f.problems?.length ? ` · ${f.problems.length} to check` : ""}{(() => { const o = observation(f); return o.states[0] === "unknown" ? "" : ` · ${o.seen} of ${o.total} seen in ${hours}h`; })()}</div>
              </button>
            </li>
          ))}
        </ul>
      )}
      {active && (
        <div className="mt-2 border-t border-line pt-2">
          {activeObs && (
            <p data-testid="flow-observed" className={`mb-2 rounded-md px-2 py-1 text-[11px] ${activeObs.states[0] === "unknown" ? "bg-raised text-ink-dim" : activeObs.seen === activeObs.total ? "bg-nominal/15 text-nominal" : "bg-degraded/15 text-degraded"}`}>
              {activeObs.states[0] === "unknown"
                ? "No telemetry yet, so nothing here is confirmed as running. Send OpenTelemetry traces to see which steps are live."
                : activeObs.seen === activeObs.total ? `All ${activeObs.total} steps seen in the last ${hours} h.` : `${activeObs.seen} of ${activeObs.total} steps seen in the last ${hours} h. Not seen: ${active!.steps.map((st, i) => (activeObs.states[i] === "not-seen" ? `${i + 1} ${name(st.nodeId)}` : null)).filter(Boolean).join(", ")}.`}
            </p>
          )}
          <ol className="space-y-1.5">
            {active.steps.map((s, i) => (
              <li key={`${s.nodeId}:${i}`} className="flex gap-2">
                <span className={`mt-px grid h-4 w-4 shrink-0 place-items-center rounded-full font-mono text-[10px] font-bold text-void ${activeObs?.states[i] === "not-seen" ? "bg-degraded" : "bg-accent"}`}>{i + 1}</span>
                <div className="min-w-0">
                  <div className="truncate text-ink">{s.label ? <span className="text-ink-dim">{s.label} · </span> : null}{name(s.nodeId)}{s.inferred ? <span className="ml-1 rounded bg-degraded/20 px-1 text-[10px] text-degraded">inferred</span> : null}{(() => { const st: StepState | undefined = activeObs?.states[i]; return st === "observed" ? <span data-testid="step-seen" className="ml-1 rounded bg-nominal/20 px-1 text-[10px] text-nominal">seen</span> : st === "not-seen" ? <span className="ml-1 rounded bg-degraded/20 px-1 text-[10px] text-degraded">not seen</span> : null; })()}{s.confidence === "low" ? <span className="ml-1 rounded bg-raised px-1 text-[10px] text-ink-dim">declared, no link known</span> : null}</div>
                  {s.evidence[0] && <div className="truncate font-mono text-[10px] text-ink-faint">{s.evidence[0].path}{s.evidence[0].lines ? `:${s.evidence[0].lines}` : ""}</div>}
                </div>
              </li>
            ))}
          </ol>
          {active.problems?.map((p) => <p key={p} className="mt-1.5 text-[11px] text-degraded">{p}</p>)}
          <button type="button" onClick={() => onPick(null)} className="mt-2 inline-flex items-center gap-1 text-accent hover:underline"><X size={11} aria-hidden />Clear</button>
        </div>
      )}
    </div>
  );
}
