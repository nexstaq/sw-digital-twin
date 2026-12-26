"use client";

import "@xyflow/react/dist/style.css";
import { Background, BackgroundVariant, EdgeLabelRenderer, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import { ArrowLeft, EyeOff, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Verdict } from "@/lib/shapes/compare";
import type { HandoffCheck } from "@/lib/shapes/pair";
import { describeType, type Shape, type UnknownShape } from "@/lib/shapes/types";
import type { ProcessHandoffView, ProcessPayload, StepView } from "@/lib/workspace/computeProcess";
import type { TraceHandoffView, TraceResult, TraceStepView } from "@/lib/workspace/computeTrace";
import { STEP_H, STEP_W, layoutLayers, leavePoint } from "@/lib/workspace/layout";
import type { HandoffTest, PartTest } from "@/lib/shapes/handoffTest";
import { TracePanel } from "./TracePanel";

const subscribe = () => () => {};
const homeFromUrl = () => new URLSearchParams(window.location.search).get("home");

type Payload = ProcessPayload & { apps: { id: string; name: string }[]; canEdit: boolean };

export const VERDICT: Record<Verdict, { color: string; text: string }> = {
  match: { color: "#2dd4a0", text: "Match" },
  compatible: { color: "#7dd3c0", text: "Compatible" },
  unknown: { color: "#f5b83d", text: "Not proven" },
  mismatch: { color: "#ff6b6b", text: "Mismatch" },
};
const STATUS_COLOR = { declared: "#a78bfa", broken: "#ff6b6b", hidden: "#8fa0ba", unchecked: "#8fa0ba" } as const;
export const STATUS_TEXT = { found: "Found in the code", declared: "Declared, not seen in the code", broken: "Broken: a step it needs is missing", hidden: "Hidden: not visible to you", unchecked: "Could not be checked yet" } as const;
export const STEP_TEXT: Record<StepView["status"], string> = { found: "Found in the code", "repo-only": "Repository (no block named)", "not-found": "Not found in the code", restricted: "Not visible to you", "not-scanned": "Not scanned for data shapes", manual: "A person does this", outside: "Not part of this workspace" };
const REVIEW_TEXT = { unreviewed: "Not reviewed", confirmed: "Confirmed", rejected: "Rejected", stale: "Changed since it was reviewed" } as const;
const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, "-");
const when = (t: number) => new Date(t).toLocaleString();
export const edgeId = (h: ProcessHandoffView) => `${h.from}>${h.to}:${h.kind}`;
export const colorOf = (h: ProcessHandoffView) => (h.status === "found" && h.verdict ? VERDICT[h.verdict].color : h.status === "found" ? "#4da3ff" : STATUS_COLOR[h.status as keyof typeof STATUS_COLOR] ?? "#8fa0ba");

// ------------------------------------------------------------------ the diagram
export interface StepData extends Record<string, unknown> { step: StepView; appName?: string; active: boolean; editable?: boolean; trace?: TraceStepView }
function StepNode({ data }: NodeProps<Node<StepData>>) {
  const { step, appName, active, trace } = data;
  const hidden = step.status === "restricted";
  const bad = step.status === "not-found";
  return (
    <div style={{ width: STEP_W, height: STEP_H }} data-testid={`process-step-${step.id}`}
      className={`overflow-hidden rounded-xl border bg-surface p-3 shadow-lg ${trace?.status === "not-reached" ? "opacity-40" : ""} ${trace?.status === "failed" ? "border-failing" : trace?.status === "reached" ? "border-nominal" : active ? "border-accent" : bad ? "border-failing" : "border-line"}`}>
      <Handle type="target" position={Position.Left} style={data.editable ? { width: 14, height: 14, background: "#4da3ff", border: "2px solid #0b1220" } : { opacity: 0 }} isConnectable={!!data.editable} />
      <Handle type="source" position={Position.Right} style={data.editable ? { width: 14, height: 14, background: "#4da3ff", border: "2px solid #0b1220" } : { opacity: 0 }} isConnectable={!!data.editable} />
      <div className="flex items-baseline gap-2">
        <span className="truncate text-sm font-semibold text-ink">{step.name}</span>
        {appName && <span className="shrink-0 rounded-full bg-raised px-1.5 py-0.5 text-[10px] text-ink-dim">{appName}</span>}
      </div>
      {hidden ? <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-dim"><EyeOff size={12} aria-hidden /> Not visible to you</p> : (
        <>
          <div className="mt-1 truncate font-mono text-[11px] text-ink-dim">{step.repo ?? "manual step"}</div>
          {step.block && <div className="truncate font-mono text-[11px] text-ink-faint">{step.block}</div>}
        </>
      )}
      <div className={`mt-1.5 text-[10px] ${bad ? "text-failing" : "text-ink-faint"}`}>{step.summary ?? STEP_TEXT[step.status]}</div>
      {trace && trace.status !== "unchecked" && <div className={`text-[10px] font-medium ${trace.status === "failed" ? "text-failing" : trace.status === "reached" ? "text-nominal" : "text-ink-dim"}`} data-testid={`trace-step-${step.id}`}>{trace.status === "reached" ? `Reached +${trace.firstOffsetMs} ms` : trace.status === "failed" ? `Failed +${trace.firstOffsetMs} ms` : "Not reached by this request"}</div>}
    </div>
  );
}

export interface HandoffData extends Record<string, unknown> { trace?: TraceHandoffView; h: ProcessHandoffView; from: { x: number; y: number }; to: { x: number; y: number }; offset: number; selected: boolean }
function HandoffEdge({ data }: EdgeProps<Edge<HandoffData>>) {
  const { h, from, to, offset, selected, trace } = data!;
  const a = leavePoint(from, to, 8, STEP_W, STEP_H), b = leavePoint(to, from, 8, STEP_W, STEP_H);
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const cx = (a.x + b.x) / 2 + (-dy / len) * offset, cy = (a.y + b.y) / 2 + (dx / len) * offset;
  const col = colorOf(h);
  const dash = h.status === "declared" || h.status === "broken" ? "6 5" : h.status === "hidden" || h.status === "unchecked" ? "2 5" : undefined;
  const ang = Math.atan2(b.y - cy, b.x - cx);
  const tip = (r: number, da: number) => `${b.x - Math.cos(ang + da) * r},${b.y - Math.sin(ang + da) * r}`;
  const d = `M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`;
  const lx = (a.x + 2 * cx + b.x) / 4, ly = (a.y + 2 * cy + b.y) / 4;
  const tr = trace?.status === "followed" ? `followed${trace.afterMs !== undefined ? ` +${trace.afterMs} ms` : ""}` : trace?.status === "stopped" ? "stopped here" : "";
  const text = [h.label ?? h.kind, tr, h.status === "found" && h.verdict ? VERDICT[h.verdict].text : h.status === "declared" ? "declared only" : h.status === "broken" ? "broken" : ""].filter(Boolean).join(" · ");
  return (
    <>
      <path d={d} fill="none" stroke="transparent" strokeWidth={18} style={{ pointerEvents: "stroke", cursor: "pointer" }} />
      <path d={d} fill="none" stroke={col} strokeWidth={selected ? 3.5 : 2} strokeDasharray={dash} />
      <polygon points={`${b.x},${b.y} ${tip(11, 0.4)} ${tip(11, -0.4)}`} fill={col} />
      <EdgeLabelRenderer>
        <div style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, borderColor: col }} data-testid={`process-handoff-${h.from}-${h.to}`}
          className="pointer-events-none absolute whitespace-nowrap rounded-full border bg-void/90 px-2 py-0.5 text-[10px] text-ink">{text}</div>
      </EdgeLabelRenderer>
    </>
  );
}
export const nodeTypes = { step: StepNode };
export const edgeTypes = { handoff: HandoffEdge };

export function Refit({ when: w }: { when: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => { const t = setTimeout(() => void fitView({ padding: 0.25, duration: 200 }), 60); return () => clearTimeout(t); }, [w, fitView]);
  return null;
}

// ------------------------------------------------------------------ the page
export function ProcessView() {
  const home = useSyncExternalStore(subscribe, homeFromUrl, () => null);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [pid, setPid] = useState<string | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [trace, setTrace] = useState<TraceResult | null>(null);
  const [sel, setSel] = useState<{ kind: "handoff"; id: string } | { kind: "step"; id: string } | { kind: "found"; id: string } | null>(null);

  useEffect(() => {
    if (!home) return;
    let alive = true;
    const run = () => fetch(`/api/workspace/process?home=${encodeURIComponent(home)}`).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!alive) return;
      if (!r.ok) { setError(j.error ?? "Could not load the workspace."); return; }
      setError(null); setData(j);
    }).catch(() => { if (alive) setError("Could not load the workspace."); });
    void run();
    const t = setInterval(run, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, [home, tick]);

  const process = useMemo(() => data?.processes.find((p) => p.id === pid) ?? data?.processes[0] ?? null, [data, pid]);
  const byId = useMemo(() => new Map((data?.handoffs ?? []).map((h) => [h.id, h])), [data]);
  const centres = useMemo(() => (process ? layoutLayers(process.steps.map((s) => s.id), process.handoffs.map((h) => ({ from: h.from, to: h.to }))) : new Map<string, { x: number; y: number }>()), [process]);
  const appName = (id?: string) => data?.apps.find((a) => a.id === id)?.name;

  const nodes: Node<StepData>[] = useMemo(() => (process?.steps ?? []).map((s) => {
    const c = centres.get(s.id)!;
    const active = sel?.kind === "step" ? sel.id === s.id : sel?.kind === "handoff" ? process!.handoffs.some((h) => edgeId(h) === sel.id && (h.from === s.id || h.to === s.id)) : false;
    return { id: s.id, type: "step", position: { x: c.x - STEP_W / 2, y: c.y - STEP_H / 2 }, width: STEP_W, height: STEP_H, draggable: false, selectable: false, data: { step: s, appName: appName(s.app), active, trace: trace?.steps.find((x) => x.id === s.id) } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [process, centres, sel, data, trace]);
  const edges: Edge<HandoffData>[] = useMemo(() => (process?.handoffs ?? []).filter((h) => centres.has(h.from) && centres.has(h.to)).map((h) => {
    const reverse = process!.handoffs.some((o) => o.from === h.to && o.to === h.from);
    const sameDir = process!.handoffs.filter((o) => o.from === h.from && o.to === h.to);
    const off = (reverse ? (h.from < h.to ? 60 : -60) : 0) + (sameDir.length > 1 ? (sameDir.indexOf(h) - (sameDir.length - 1) / 2) * 44 : 0);
    return { id: edgeId(h), type: "handoff", source: h.from, target: h.to, data: { h, from: centres.get(h.from)!, to: centres.get(h.to)!, offset: off, selected: sel?.kind === "handoff" && sel.id === edgeId(h), trace: trace?.handoffs.find((x) => x.from === h.from && x.to === h.to && x.kind === h.kind) } };
  }), [process, centres, sel, trace]);

  const selectedHandoff = sel?.kind === "handoff" ? process?.handoffs.find((h) => edgeId(h) === sel.id) ?? null : null;
  const selectedFound = sel?.kind === "found" ? byId.get(sel.id) ?? null : null;
  const selectedStep = sel?.kind === "step" ? process?.steps.find((s) => s.id === sel.id) ?? null : null;

  return (
    <main className="flex h-dvh w-full flex-col" data-testid="process">
      <header className="flex shrink-0 flex-wrap items-center gap-4 border-b border-line bg-void px-5 py-3">
        <a href={home ? `/workspace/landscape?home=${encodeURIComponent(home)}` : "/repos"} className="inline-flex items-center gap-1.5 text-xs text-ink-dim hover:text-ink"><ArrowLeft size={12} aria-hidden /> Landscape</a>
        <div>
          <h1 className="text-sm font-semibold text-ink">{data?.name ?? "Process"}</h1>
          <p className="text-[11px] text-ink-faint">How the repositories hand data to each other, and whether what is sent matches what is expected.</p>
        </div>
        {home && <button type="button" onClick={() => setTraceOpen((o) => !o)} aria-pressed={traceOpen} data-testid="to-trace" className="rounded-lg border border-line px-2.5 py-1 text-xs text-accent hover:bg-raised">Follow a request</button>}
        {home && <a href={`/workspace/process/edit?home=${encodeURIComponent(home)}`} className="rounded-lg border border-line px-2.5 py-1 text-xs text-accent hover:bg-raised" data-testid="to-workbench">Edit in the workbench</a>}
        {data && data.processes.length > 1 && (
          <div className="flex gap-1" role="tablist" aria-label="Processes">
            {data.processes.map((p) => <button key={p.id} role="tab" aria-selected={p.id === process?.id} onClick={() => { setPid(p.id); setSel(null); }} className={`rounded-lg px-2.5 py-1 text-xs ${p.id === process?.id ? "bg-raised text-ink" : "text-ink-dim hover:text-ink"}`}>{p.name}</button>)}
          </div>
        )}
        {data && data.repos.some((r) => r.status === "restricted") && <span className="ml-auto rounded-full bg-raised px-2.5 py-1 text-[11px] text-ink-dim" data-testid="process-hidden">{data.repos.filter((r) => r.status === "restricted").length} {data.repos.filter((r) => r.status === "restricted").length === 1 ? "repository" : "repositories"} not visible to you</span>}
      </header>

      {!home && <p className="grid flex-1 place-content-center text-sm text-ink-dim">Open a workspace from its home repository: <span className="font-mono">/workspace/process?home=owner/name</span>.</p>}
      {home && !data && !error && <p className="grid flex-1 place-content-center text-sm text-ink-dim"><span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</span></p>}
      {error && <p className="grid flex-1 place-content-center px-6 text-center text-sm text-ink-dim" role="alert" data-testid="process-error">{error}</p>}

      {data && (
        <div className="flex min-h-0 flex-1">
          <aside className="w-80 shrink-0 overflow-y-auto border-r border-line bg-surface/60 p-3 text-xs" aria-label="Handoffs">
            <Sidebar data={data} process={process} selected={selectedHandoff ? edgeId(selectedHandoff) : null} selectedFound={selectedFound?.id ?? null} onPick={(id) => setSel({ kind: "handoff", id })} onPickFound={(id) => setSel({ kind: "found", id })} />
          </aside>
          <div className="relative min-w-0 flex-1">
            {process ? (
              <ReactFlowProvider>
                <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: 0.25 }} minZoom={0.3} maxZoom={1.5}
                  nodesDraggable={false} nodesConnectable={false} proOptions={{ hideAttribution: true }}
                  onEdgeClick={(_, e) => setSel({ kind: "handoff", id: e.id })} onNodeClick={(_, n) => setSel({ kind: "step", id: n.id })} onPaneClick={() => setSel(null)}>
                  <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#22304d" />
                  <Refit when={`${process.id}|${sel ? "open" : "closed"}|${nodes.length}`} />
                </ReactFlow>
              </ReactFlowProvider>
            ) : <Empty data={data} />}
          </div>
          {(selectedHandoff || selectedStep || selectedFound || traceOpen) && (
            <aside className="w-[28rem] shrink-0 overflow-y-auto border-l border-line bg-surface/60 p-4 text-xs" aria-label="Details" data-testid="handoff-details">
              {traceOpen && <TracePanel home={data.home} process={process} onResult={setTrace} onClose={() => { setTraceOpen(false); setTrace(null); }} />}
              {!traceOpen && selectedHandoff && <HandoffDetails key={edgeId(selectedHandoff)} h={selectedHandoff} process={process!} byId={byId} data={data} home={data.home} onClose={() => setSel(null)} onChanged={() => setTick((t) => t + 1)} />}
              {!traceOpen && selectedFound && <FoundDetails key={selectedFound.id} c={selectedFound} canEdit={data.canEdit} home={data.home} onClose={() => setSel(null)} onChanged={() => setTick((t) => t + 1)} />}
              {!traceOpen && selectedStep && <StepDetails step={selectedStep} appName={appName(selectedStep.app)} onClose={() => setSel(null)} />}
            </aside>
          )}
        </div>
      )}
    </main>
  );
}

function Empty({ data }: { data: Payload }) {
  return (
    <div className="grid h-full place-content-center px-8 text-center text-sm text-ink-dim" data-testid="process-empty">
      <p>No process is declared and no handoff between these repositories was found.</p>
      <p className="mt-2 text-xs text-ink-faint">We look for a call from one repository to another&apos;s route, and a queue or event with a producer in one and a consumer in another. {data.notes[0] ?? "Declare a process in .twin/process.yml to draw your own."}</p>
    </div>
  );
}

function Sidebar({ data, process, selected, selectedFound, onPick, onPickFound }: { data: Payload; process: Payload["processes"][number] | null; selected: string | null; selectedFound: string | null; onPick: (id: string) => void; onPickFound: (id: string) => void }) {
  const step = (id: string) => process?.steps.find((s) => s.id === id)?.name ?? id;
  return (
    <>
      <h2 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{process?.detected ? "Handoffs found" : "Handoffs"} ({process?.handoffs.length ?? 0})</h2>
      <ul className="mt-1 space-y-0.5">
        {(process?.handoffs ?? []).map((h) => (
          <li key={edgeId(h)}>
            <button type="button" onClick={() => onPick(edgeId(h))} data-testid={`process-link-${h.from}-${h.to}`} className={`w-full rounded-lg px-2 py-1.5 text-left hover:bg-raised ${selected === edgeId(h) ? "bg-raised" : ""}`}>
              <div className="flex items-center gap-1.5 text-ink"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf(h) }} aria-hidden /><span className="truncate">{step(h.from)} → {step(h.to)}</span></div>
              <div className="ml-3.5 text-[10px] text-ink-faint">{h.status === "found" && h.verdict ? VERDICT[h.verdict].text : STATUS_TEXT[h.status]}</div>
            </button>
          </li>
        ))}
      </ul>
      <FoundList data={data} selected={selectedFound} onPick={onPickFound} />
      {data.problems.length > 0 && <><h2 className="mt-4 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Problems in .twin/process.yml</h2><ul className="mt-1 space-y-1 text-ink-dim" data-testid="process-problems">{data.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></>}
      {data.unmatched.length > 0 && (
        <details className="mt-4" data-testid="process-unmatched">
          <summary className="cursor-pointer text-[11px] font-medium uppercase tracking-wider text-ink-faint">Not matched ({data.unmatched.length})</summary>
          <ul className="mt-1 space-y-1.5 text-ink-dim">{data.unmatched.slice(0, 40).map((u, i) => <li key={i}><span className="text-ink">{u.block}</span><div className="font-mono text-[10px] text-ink-faint">{u.repo}: {u.path}:{u.lines}</div>{u.reason}</li>)}</ul>
        </details>
      )}
      <h2 className="mt-4 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Scanned</h2>
      <ul className="mt-1 space-y-0.5 text-ink-dim">
        {data.repos.map((r) => <li key={r.repo} className="flex gap-2"><span className="truncate font-mono">{r.status === "restricted" ? "hidden repository" : r.repo}</span><span className="ml-auto shrink-0 text-ink-faint">{r.status === "ok" ? `${r.sha?.slice(0, 7)}` : r.status === "no-shapes" ? "rescan needed" : r.status}</span></li>)}
      </ul>
      {data.notes.map((n, i) => <p key={i} className="mt-2 text-ink-faint">{n}</p>)}
      <Legend />
    </>
  );
}

const ORDER_V: Verdict[] = ["mismatch", "unknown", "compatible", "match"];
const SHOWN = 60;
/** every handoff the scans found, worst first: what the diagram groups, one by one */
function FoundList({ data, selected, onPick }: { data: Payload; selected: string | null; onPick: (id: string) => void }) {
  if (!data.handoffs.length) return null;
  const list = [...data.handoffs].sort((a, b) => ORDER_V.indexOf(a.verdict) - ORDER_V.indexOf(b.verdict));
  return (
    <>
      <h2 className="mt-4 text-[11px] font-medium uppercase tracking-wider text-ink-faint">All handoffs found ({list.length})</h2>
      <p className="mt-0.5 text-ink-faint">Worst first. Click one to see what is sent against what is expected.</p>
      <ul className="mt-1 space-y-0.5" data-testid="found-list">
        {list.slice(0, SHOWN).map((h) => (
          <li key={h.id}>
            <button type="button" onClick={() => onPick(h.id)} data-testid="found-item" className={`w-full rounded-lg px-2 py-1.5 text-left hover:bg-raised ${selected === h.id ? "bg-raised" : ""}`}>
              <div className="flex items-center gap-1.5 text-ink"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: VERDICT[h.verdict].color }} aria-hidden /><span className="truncate font-mono text-[11px]">{h.key.replace(/^(http|queue|event):/, "")}</span></div>
              <div className="ml-3.5 truncate text-[10px] text-ink-faint">{VERDICT[h.verdict].text} · {h.from.path.split("/").slice(-2).join("/")} → {h.to.path.split("/").slice(-2).join("/")}</div>
            </button>
          </li>
        ))}
      </ul>
      {list.length > SHOWN && <p className="mt-1 text-ink-faint">{list.length - SHOWN} more, all not proven or better.</p>}
    </>
  );
}

function FoundDetails({ c, canEdit, home, onClose, onChanged }: { c: HandoffCheck; canEdit: boolean; home: string; onClose: () => void; onChanged: () => void }) {
  return (
    <div>
      <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><h2 className="text-sm font-semibold text-ink">A handoff found in the code</h2><p className="mt-0.5 text-ink-dim">{c.from.repo === c.to.repo ? `Inside ${c.from.repo}` : `${c.from.repo} to ${c.to.repo}`}</p></div><button type="button" onClick={onClose} aria-label="Close" className="text-ink-faint hover:text-ink">✕</button></div>
      <CheckBox c={c} canEdit={canEdit} home={home} onChanged={onChanged} />
    </div>
  );
}

function Legend() {
  return (
    <ul className="mt-4 space-y-1 border-t border-line pt-3 text-[11px] text-ink-dim" aria-label="Legend">
      {(["match", "compatible", "unknown", "mismatch"] as Verdict[]).map((v) => <li key={v} className="flex items-center gap-2"><span className="h-0.5 w-5 rounded" style={{ background: VERDICT[v].color }} aria-hidden />{VERDICT[v].text}{v === "unknown" ? " (a side could not be read)" : ""}</li>)}
      <li className="flex items-center gap-2"><span className="h-0 w-5 border-t-2 border-dashed" style={{ borderColor: STATUS_COLOR.declared }} aria-hidden />Declared, not seen in the code</li>
      <li className="flex items-center gap-2"><span className="h-0 w-5 border-t-2 border-dashed" style={{ borderColor: STATUS_COLOR.broken }} aria-hidden />Broken</li>
    </ul>
  );
}

function StepDetails({ step, appName, onClose }: { step: StepView; appName?: string; onClose: () => void }) {
  return (
    <div>
      <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><h2 className="text-sm font-semibold text-ink">{step.name}</h2><p className="mt-0.5 text-ink-dim">{STEP_TEXT[step.status]}</p></div><button type="button" onClick={onClose} aria-label="Close" className="text-ink-faint hover:text-ink">✕</button></div>
      {step.status !== "restricted" && <dl className="mt-3 space-y-1.5 text-ink-dim">
        {appName && <div>Application: <span className="text-ink">{appName}</span></div>}
        {step.repo && <div>Repository: <span className="font-mono text-ink">{step.repo}</span></div>}
        {step.block && <div>Block: <span className="font-mono text-ink">{step.block}</span></div>}
        {step.matched && <div>Found at: <span className="font-mono text-ink">{step.matched}</span></div>}
      </dl>}
      {step.note && <p className="mt-3 text-ink-dim">{step.note}</p>}
    </div>
  );
}

const isShape = (s: Shape | UnknownShape): s is Shape => !("unknown" in s);
function ShapeBox({ title, s, href }: { title: string; s: Shape | UnknownShape; href?: string }) {
  return (
    <div className="min-w-0 flex-1 rounded-md bg-raised p-2">
      <div className="text-[10px] uppercase tracking-wider text-ink-faint">{title}</div>
      {isShape(s) ? (
        <>
          <div className="mt-1 break-words font-mono text-[11px] text-ink">{describeType(s.root, 0)}</div>
          <div className="mt-1.5 text-[10px] text-ink-faint">{s.source}{s.partial ? " · partly read" : ""}{s.truncated ? " · cut short" : ""}</div>
          <div className="truncate font-mono text-[10px] text-ink-faint">{s.evidence.repo ? `${s.evidence.repo}: ` : ""}{s.evidence.path}{s.evidence.lines ? `:${s.evidence.lines}` : ""}</div>
          {href && <a href={href} download className="mt-1.5 inline-block text-[10px] text-accent hover:underline" data-testid="export-schema">Export JSON Schema</a>}
        </>
      ) : (
        <>
          <div className="mt-1 text-ink-dim">Could not be read</div>
          <div className="mt-1 text-[11px] text-ink-faint">{s.reason}</div>
        </>
      )}
    </div>
  );
}

function HandoffDetails({ h, process, byId, data, home, onClose, onChanged }: { h: ProcessHandoffView; process: Payload["processes"][number]; byId: Map<string, HandoffCheck>; data: Payload; home: string; onClose: () => void; onChanged: () => void }) {
  const from = process.steps.find((s) => s.id === h.from), to = process.steps.find((s) => s.id === h.to);
  const checks = h.checks.map((id) => byId.get(id)).filter((x): x is HandoffCheck => !!x);
  return (
    <div>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-ink">{from?.name} → {to?.name}</h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-ink-dim" data-testid="handoff-status"><span className="h-2 w-2 rounded-full" style={{ background: colorOf(h) }} aria-hidden />{STATUS_TEXT[h.status]}{h.status === "found" && h.verdict ? ` · ${VERDICT[h.verdict].text}` : ""}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="text-ink-faint hover:text-ink">✕</button>
      </div>
      {h.note && <p className="mt-2 text-ink-dim">{h.note}</p>}
      {h.seenInTraces && <p className="mt-2 rounded-md bg-raised px-2 py-1.5 text-ink-dim" data-testid="handoff-traces">Traces show these two applications calling each other: {h.seenInTraces.calls} calls in 24 h, last {when(h.seenInTraces.lastSeen)}. (Application level, not tied to this one handoff.)</p>}
      {h.carries && <p className="mt-2 text-ink-dim">Carries: <span className="text-ink">{h.carries}</span></p>}
      {checks.map((c) => <CheckBox key={c.id} c={c} canEdit={data.canEdit} home={home} onChanged={onChanged} />)}
    </div>
  );
}

const schemaHref = (home: string, id: string, part: string, side: "sent" | "expected") => `/api/workspace/process/schema?${new URLSearchParams({ home, id, part, side })}`;
const TEST_TEXT = { pass: "Every sample was accepted", fail: "Some samples would not be accepted", "cannot-test": "Cannot be tested" } as const;
const TEST_COLOR = { pass: "#2dd4a0", fail: "#ff6b6b", "cannot-test": "#f5b83d" } as const;

function TestResult({ p }: { p: PartTest }) {
  return (
    <div className="mt-2 rounded-md bg-raised p-2" data-testid={`test-part-${slug(p.label)}`}>
      <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: TEST_COLOR[p.status] }} aria-hidden /><span className="text-ink">{p.label}: {TEST_TEXT[p.status]}</span></div>
      {p.reasons.map((r, i) => <p key={i} className="mt-1 text-ink-dim">{r}</p>)}
      {p.disagrees && <p className="mt-1 text-[#f5b83d]" data-testid="test-disagrees">{p.disagrees}</p>}
      {p.samples.map((x) => (
        <details key={x.label} className="mt-1.5" open={x.issues.length > 0 && p.samples.filter((y) => y.issues.length).indexOf(x) === 0}>
          <summary className="cursor-pointer text-ink-dim">{x.label}: {x.issues.length ? <span className="text-failing">{x.issues.length === 1 ? "1 problem" : `${x.issues.length} problems`}</span> : "accepted"}</summary>
          <pre className="mt-1 overflow-x-auto rounded bg-void p-2 font-mono text-[10px] text-ink">{x.json}</pre>
          {x.issues.map((i, n) => <p key={n} className="mt-1 text-failing"><span className="font-mono">{i.path}</span> {i.message}</p>)}
        </details>
      ))}
    </div>
  );
}

function CheckBox({ c, canEdit, home, onChanged }: { c: HandoffCheck; canEdit: boolean; home: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<HandoffTest | null>(null);
  const [testing, setTesting] = useState(false);
  const runTest = async () => {
    setTesting(true); setErr(null);
    const res = await fetch("/api/workspace/process/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ home, id: c.id }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setErr(j.error ?? "Could not run the test."); else setTest(j.test);
    setTesting(false);
  };
  const decide = async (status: "confirmed" | "rejected" | "clear") => {
    setBusy(true); setErr(null);
    const res = await fetch("/api/workspace/process", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ home, id: c.id, status }) });
    if (!res.ok) setErr((await res.json().catch(() => ({}))).error ?? "Could not save that.");
    else onChanged();
    setBusy(false);
  };
  return (
    <section className="mt-4 rounded-lg border border-line p-3" data-testid={`check-${slug(c.key)}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] text-ink">{c.key.replace(/^(http|queue|event):/, "")}</span>
        <span className="ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium text-void" style={{ background: VERDICT[c.verdict].color }} data-testid="check-verdict">{VERDICT[c.verdict].text}</span>
      </div>
      <div className="mt-1 font-mono text-[10px] text-ink-faint">{c.from.repo}: {c.from.path}:{c.from.lines} → {c.to.repo}: {c.to.path}:{c.to.lines}</div>

      {c.checks.map((k) => (
        <div key={k.label} className="mt-3" data-testid={`check-part-${slug(k.label)}`}>
          <div className="flex items-center gap-2 text-ink"><span className="font-medium">{k.label}</span><span className="text-[11px]" style={{ color: VERDICT[k.comparison.verdict].color }}>{VERDICT[k.comparison.verdict].text}</span>{k.comparison.trust === "inferred" && <span className="text-[10px] text-ink-faint">(sender&apos;s shape worked out from values)</span>}</div>
          <div className="mt-1.5 flex gap-2"><ShapeBox title="Sent" s={k.producer} href={schemaHref(home, c.id, k.label, "sent")} /><ShapeBox title="Expected" s={k.consumer} href={schemaHref(home, c.id, k.label, "expected")} /></div>
          {k.comparison.diffs.filter((d) => d.kind !== "unused").length > 0 && (
            <table className="mt-2 w-full text-left text-[11px]"><tbody>
              {k.comparison.diffs.filter((d) => d.kind !== "unused").map((d, i) => (
                <tr key={i} className="border-t border-line align-top"><td className="py-1 pr-2 font-mono text-ink">{d.path}</td><td className="py-1 pr-2 text-ink-dim">{d.kind}</td><td className="py-1 text-ink-dim">{d.note}{d.hint ? <span className="block text-ink-faint">{d.hint}</span> : null}</td></tr>
              ))}
            </tbody></table>
          )}
          {k.comparison.reasons.filter((r) => !r.startsWith("$")).length > 0 && <ul className="mt-2 space-y-0.5 text-ink-faint">{k.comparison.reasons.filter((r) => !r.startsWith("$")).slice(0, 4).map((r, i) => <li key={i}>{r}</li>)}</ul>}
        </div>
      ))}

      <div className="mt-3 border-t border-line pt-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void runTest()} disabled={testing} data-testid="handoff-test" className="rounded-lg border border-line px-3 py-1.5 text-ink hover:bg-raised disabled:opacity-50">{testing ? "Testing…" : "Test this handoff"}</button>
          <span className="text-[10px] text-ink-faint">Made-up values, checked here. Nothing is sent anywhere.</span>
        </div>
        {test && <div data-testid="test-result">{test.parts.length ? test.parts.map((p) => <TestResult key={p.label} p={p} />) : <p className="mt-2 text-ink-dim">Nothing crosses this handoff to test.</p>}</div>}
      </div>
      <div className="mt-3 border-t border-line pt-2">
        <p className="text-ink-dim" data-testid="handoff-review">{REVIEW_TEXT[c.review]}{c.decidedBy && c.decidedAt ? ` by ${c.decidedBy} on ${when(c.decidedAt)}` : ""}{c.review === "stale" ? ". Look again." : ""}</p>
        {canEdit ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void decide("confirmed")} data-testid="handoff-confirm" className="rounded-lg bg-nominal px-3 py-1.5 font-medium text-void disabled:opacity-50">Confirm</button>
            <button type="button" disabled={busy} onClick={() => void decide("rejected")} data-testid="handoff-reject" className="rounded-lg border border-line px-3 py-1.5 text-ink hover:bg-raised disabled:opacity-50">Reject</button>
            {c.review !== "unreviewed" && <button type="button" disabled={busy} onClick={() => void decide("clear")} className="rounded-lg px-3 py-1.5 text-accent hover:underline disabled:opacity-50">Clear</button>}
          </div>
        ) : <p className="mt-2 text-ink-faint">Only people with write access to the home repository can confirm or reject.</p>}
        {c.verdict === "unknown" && canEdit && <p className="mt-1 text-[10px] text-ink-faint">Confirming a handoff that is not proven records that you vouch for it. It stays &ldquo;not proven&rdquo;.</p>}
        {err && <p role="alert" className="mt-1 text-failing">{err}</p>}
      </div>
    </section>
  );
}
