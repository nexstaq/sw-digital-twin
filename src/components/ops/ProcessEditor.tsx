"use client";

import "@xyflow/react/dist/style.css";
import { Background, BackgroundVariant, ReactFlow, ReactFlowProvider, type Connection, type Edge, type Node } from "@xyflow/react";
import { ArrowLeft, Download, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Candidate, ProcessViewData, StepView } from "@/lib/workspace/computeProcess";
import { STEP_H, STEP_W, layoutLayers } from "@/lib/workspace/layout";
import { lineDiff } from "@/lib/workspace/lineDiff";
import { MAX_HANDOFFS, MAX_PROCESSES, MAX_STEPS, STEP_KINDS, serializeProcesses, type Handoff, type Process, type Step } from "@/lib/workspace/process";
import { HandoffData, Refit, StepData, STATUS_TEXT, edgeId, edgeTypes, nodeTypes } from "./ProcessView";

const subscribe = () => () => {};
const homeFromUrl = () => new URLSearchParams(window.location.search).get("home");

interface Catalog { name: string; home: string; apps: { id: string; name: string }[]; repos: { repo: string; app: string; blocks: Candidate[] }[]; declared: Process[]; hidden: number }
interface Preview { process?: ProcessViewData; problems?: string[]; invalid?: string }

const uniqueId = (base: string, used: Set<string>) => {
  const b = base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "step";
  let id = /^[a-z0-9]/.test(b) ? b : `s-${b}`, n = 2;
  while (used.has(id)) id = `${b}-${n++}`.slice(0, 40);
  return id;
};
const kindOfStep = (s?: Step): Handoff["kind"] => (s?.kind === "queue" || s?.kind === "event" || s?.kind === "manual" ? s.kind : "http");
const fieldCls = "w-full rounded-md border border-line bg-raised px-2 py-1 text-xs text-ink outline-none focus:border-accent";

export function ProcessEditor() {
  const home = useSyncExternalStore(subscribe, homeFromUrl, () => null);
  const [cat, setCat] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState<Process[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [preview, setPreview] = useState<Preview>({});
  const [tab, setTab] = useState<"file" | "changes">("changes");
  const [copied, setCopied] = useState(false);
  const [original, setOriginal] = useState("");

  useEffect(() => {
    if (!home) return;
    let alive = true;
    fetch(`/api/workspace/process/draft?home=${encodeURIComponent(home)}`).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!alive) return;
      if (!r.ok) { setError(j.error ?? "Could not load the workspace."); return; }
      setOriginal(j.declared.length ? serializeProcesses(j.declared) : "");
      setCat(j);
      setAll(j.declared.length ? j.declared : [{ id: "process-1", name: "New process", steps: [{ id: "step-1", name: "First step", kind: "http" }], handoffs: [] }]);
    }).catch(() => { if (alive) setError("Could not load the workspace."); });
    return () => { alive = false; };
  }, [home]);

  const draft: Process | null = all?.[idx] ?? null;
  const update = (fn: (p: Process) => Process) => setAll((a) => (a ? a.map((p, i) => (i === idx ? fn(p) : p)) : a));
  const text = useMemo(() => (all ? serializeProcesses(all) : ""), [all]);
  const changed = !!all && text !== original;

  // a live verdict for the draft, from the server (it knows what this viewer may read); the newest request wins
  useEffect(() => {
    if (!home || !draft) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch("/api/workspace/process/draft", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ home, process: draft }), signal: ctl.signal })
        .then((r) => r.json()).then((j) => setPreview(j)).catch(() => {});
    }, 350);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [home, draft]);

  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  // ----- diagram: the draft's steps and handoffs, with the server's status laid over them
  const shown = draft ? preview.process : undefined;
  const stepViews: StepView[] = useMemo(() => (draft?.steps ?? []).map((s) => shown?.steps.find((x) => x.id === s.id) ?? { id: s.id, name: s.name, repo: s.repo, block: s.block, kind: s.kind, status: "repo-only" as const }), [draft, shown]);
  const centres = useMemo(() => layoutLayers(stepViews.map((s) => s.id), (draft?.handoffs ?? []).map((h) => ({ from: h.from, to: h.to }))), [stepViews, draft]);
  const nodes: Node<StepData>[] = useMemo(() => stepViews.map((s) => {
    const c = centres.get(s.id)!;
    // name and block follow the draft at once; the status follows the server a moment later
    const d = draft?.steps.find((x) => x.id === s.id);
    return { id: s.id, type: "step", position: { x: c.x - STEP_W / 2, y: c.y - STEP_H / 2 }, width: STEP_W, height: STEP_H, draggable: false, selectable: false, data: { step: { ...s, name: d?.name ?? s.name, block: d?.block, repo: d?.repo ?? s.repo }, appName: cat?.apps.find((a) => a.id === s.app)?.name, active: false, editable: true } };
  }), [stepViews, centres, draft, cat]);
  const edges: Edge<HandoffData>[] = useMemo(() => (draft?.handoffs ?? []).filter((h) => centres.has(h.from) && centres.has(h.to)).map((h, i, arr) => {
    const v = shown?.handoffs.find((x) => x.from === h.from && x.to === h.to && x.kind === h.kind);
    const view = { from: h.from, to: h.to, kind: h.kind, label: h.label, carries: h.carries, status: "declared" as const, checks: [], ...(v ?? {}) };
    const same = arr.filter((o) => o.from === h.from && o.to === h.to);
    const reverse = arr.some((o) => o.from === h.to && o.to === h.from);
    const off = (reverse ? (h.from < h.to ? 60 : -60) : 0) + (same.length > 1 ? (same.indexOf(h) - (same.length - 1) / 2) * 44 : 0);
    return { id: `${edgeId(view)}#${i}`, type: "handoff", source: h.from, target: h.to, data: { h: view, from: centres.get(h.from)!, to: centres.get(h.to)!, offset: off, selected: false } };
  }), [draft, centres, shown]);

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    update((p) => {
      const kind = kindOfStep(p.steps.find((s) => s.id === c.target));
      if (p.handoffs.length >= MAX_HANDOFFS || p.handoffs.some((h) => h.from === c.source && h.to === c.target && h.kind === kind)) return p;
      return { ...p, handoffs: [...p.handoffs, { from: c.source!, to: c.target!, kind }] };
    });
  };

  const setStep = (id: string, patch: Partial<Step>) => update((p) => ({ ...p, steps: p.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));
  const addStep = () => update((p) => {
    if (p.steps.length >= MAX_STEPS) return p;
    const name = `Step ${p.steps.length + 1}`;
    return { ...p, steps: [...p.steps, { id: uniqueId(name, new Set(p.steps.map((s) => s.id))), name, kind: "http" }] };
  });
  const removeStep = (id: string) => update((p) => (p.steps.length <= 1 ? p : { ...p, steps: p.steps.filter((s) => s.id !== id), handoffs: p.handoffs.filter((h) => h.from !== id && h.to !== id) }));
  const setHandoff = (i: number, patch: Partial<Handoff>) => update((p) => ({ ...p, handoffs: p.handoffs.map((h, j) => (j === i ? { ...h, ...patch } : h)) }));
  const addHandoff = () => update((p) => (p.steps.length < 2 || p.handoffs.length >= MAX_HANDOFFS ? p : { ...p, handoffs: [...p.handoffs, { from: p.steps[0].id, to: p.steps[1].id, kind: kindOfStep(p.steps[1]) }] }));
  const addProcess = () => { if (!all || all.length >= MAX_PROCESSES) return; const id = uniqueId("process", new Set(all.map((p) => p.id))); setAll([...all, { id, name: "New process", steps: [{ id: "step-1", name: "First step", kind: "http" }], handoffs: [] }]); setIdx(all.length); setPreview({}); };
  const removeProcess = () => { if (!all || all.length <= 1 || !window.confirm(`Remove "${draft?.name}" from this draft? The file in your repository is not changed.`)) return; setAll(all.filter((_, i) => i !== idx)); setIdx(0); setPreview({}); };

  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } };
  const download = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/yaml" })); a.download = "process.yml"; a.click(); URL.revokeObjectURL(a.href); };
  const diff = useMemo(() => lineDiff(original, text), [original, text]);
  const problems = [...(preview.invalid ? [preview.invalid] : []), ...(preview.problems ?? [])];
  const blocksFor = (s: Step): Candidate[] => (cat?.repos.find((r) => r.repo === s.repo)?.blocks ?? []).filter((b) => (s.kind === "queue" ? b.spec.startsWith("queue:") : s.kind === "event" ? b.spec.startsWith("event:") : s.kind === "http" ? /^[A-Z]+ \//.test(b.spec) : false));

  return (
    <main className="flex h-dvh w-full flex-col" data-testid="editor">
      <header className="flex shrink-0 flex-wrap items-center gap-4 border-b border-line bg-void px-5 py-3">
        <a href={home ? `/workspace/process?home=${encodeURIComponent(home)}` : "/repos"} className="inline-flex items-center gap-1.5 text-xs text-ink-dim hover:text-ink"><ArrowLeft size={12} aria-hidden /> Process</a>
        <div>
          <h1 className="text-sm font-semibold text-ink">Process workbench</h1>
          <p className="text-[11px] text-ink-faint">Pick the steps, connect them, and see at once whether what is sent matches what is expected. Nothing is saved until you add the file to your repository.</p>
        </div>
        {all && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className="text-[11px] text-ink-faint" htmlFor="proc-pick">Process</label>
            <select id="proc-pick" value={idx} onChange={(e) => { setIdx(Number(e.target.value)); setPreview({}); }} className="rounded-md border border-line bg-raised px-2 py-1 text-xs text-ink">
              {all.map((p, i) => <option key={p.id} value={i}>{p.name}</option>)}
            </select>
            <button type="button" onClick={addProcess} disabled={all.length >= MAX_PROCESSES} className="rounded-md border border-line px-2 py-1 text-xs text-ink hover:bg-raised disabled:opacity-40">New process</button>
            <button type="button" onClick={removeProcess} disabled={all.length <= 1} className="rounded-md px-2 py-1 text-xs text-ink-dim hover:text-failing disabled:opacity-40">Remove</button>
          </div>
        )}
      </header>

      {!home && <p className="grid flex-1 place-content-center text-sm text-ink-dim">Open the workbench from a workspace&apos;s home repository: <span className="font-mono">/workspace/process/edit?home=owner/name</span>.</p>}
      {home && !cat && !error && <p className="grid flex-1 place-content-center text-sm text-ink-dim"><span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</span></p>}
      {error && <p className="grid flex-1 place-content-center px-6 text-center text-sm text-ink-dim" role="alert" data-testid="editor-error">{error}</p>}

      {cat && draft && (
        <div className="flex min-h-0 flex-1">
          <aside className="w-[26rem] shrink-0 space-y-5 overflow-y-auto border-r border-line bg-surface/60 p-4 text-xs" aria-label="Edit process">
            <div className="grid grid-cols-2 gap-2">
              <label className="col-span-2 block text-ink-dim">Process name<input aria-label="Process name" className={`${fieldCls} mt-1`} maxLength={80} value={draft.name} onChange={(e) => update((p) => ({ ...p, name: e.target.value }))} /></label>
            </div>

            <section aria-label="Steps">
              <div className="flex items-center"><h2 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Steps ({draft.steps.length}/{MAX_STEPS})</h2>
                <button type="button" onClick={addStep} disabled={draft.steps.length >= MAX_STEPS} data-testid="editor-add-step" className="ml-auto inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-ink hover:bg-raised disabled:opacity-40"><Plus size={12} aria-hidden /> Add step</button></div>
              <ul className="mt-2 space-y-3">
                {draft.steps.map((s, n) => {
                  const st = stepViews.find((x) => x.id === s.id);
                  const opts = blocksFor(s);
                  return (
                    <li key={s.id} className="rounded-lg border border-line p-2.5" data-testid={`editor-step-${s.id}`}>
                      <div className="flex items-center gap-2">
                        <input aria-label={`Name of step ${n + 1}`} className={fieldCls} maxLength={80} value={s.name} onChange={(e) => setStep(s.id, { name: e.target.value })} />
                        <button type="button" onClick={() => removeStep(s.id)} disabled={draft.steps.length <= 1} aria-label={`Remove step ${s.name}`} className="shrink-0 rounded-md p-1 text-ink-faint hover:text-failing disabled:opacity-30"><Trash2 size={13} aria-hidden /></button>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <label className="text-ink-dim">Repository
                          <select aria-label={`Repository of ${s.name}`} className={`${fieldCls} mt-1`} value={s.repo ?? ""} onChange={(e) => setStep(s.id, { repo: e.target.value || undefined, block: undefined })}>
                            <option value="">None (a person does this)</option>
                            {cat.repos.map((r) => <option key={r.repo} value={r.repo}>{r.repo}</option>)}
                            {s.repo && !cat.repos.some((r) => r.repo === s.repo) && <option value={s.repo}>{s.repo} (not visible to you)</option>}
                          </select>
                        </label>
                        <label className="text-ink-dim">Kind
                          <select aria-label={`Kind of ${s.name}`} className={`${fieldCls} mt-1`} value={s.kind} onChange={(e) => setStep(s.id, { kind: e.target.value as Step["kind"], block: undefined })}>
                            {STEP_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                          </select>
                        </label>
                      </div>
                      {s.kind !== "manual" && (
                        <label className="mt-2 block text-ink-dim">Block in that repository (optional)
                          <input aria-label={`Block of ${s.name}`} className={`${fieldCls} mt-1 font-mono`} list={`blocks-${s.id}`} maxLength={160} placeholder={opts.length ? "Choose or type, e.g. POST /api/orders" : s.repo ? "No blocks found; type one if you know it" : "Choose a repository first"} value={s.block ?? ""} onChange={(e) => setStep(s.id, { block: e.target.value || undefined })} />
                          <datalist id={`blocks-${s.id}`}>{opts.map((b) => <option key={b.spec} value={b.spec}>{b.where}</option>)}</datalist>
                        </label>
                      )}
                      {st && <p className="mt-1.5 text-[10px] text-ink-faint" data-testid={`editor-step-status-${s.id}`}>{st.note ?? (shown ? STATUS_TEXT_STEP(st) : "")}</p>}
                    </li>
                  );
                })}
              </ul>
            </section>

            <section aria-label="Handoffs">
              <div className="flex items-center"><h2 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Handoffs ({draft.handoffs.length}/{MAX_HANDOFFS})</h2>
                <button type="button" onClick={addHandoff} disabled={draft.steps.length < 2 || draft.handoffs.length >= MAX_HANDOFFS} data-testid="editor-add-handoff" className="ml-auto inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-ink hover:bg-raised disabled:opacity-40"><Plus size={12} aria-hidden /> Add handoff</button></div>
              <p className="mt-1 text-ink-faint">You can also drag from the dot on the right of one step to the dot on the left of another.</p>
              <ul className="mt-2 space-y-3">
                {draft.handoffs.map((h, i) => {
                  const v = shown?.handoffs.find((x) => x.from === h.from && x.to === h.to && x.kind === h.kind);
                  return (
                    <li key={i} className="rounded-lg border border-line p-2.5" data-testid={`editor-handoff-${h.from}-${h.to}`}>
                      <div className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-1.5">
                        <select aria-label={`From, handoff ${i + 1}`} className={fieldCls} value={h.from} onChange={(e) => setHandoff(i, { from: e.target.value })}>{draft.steps.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                        <span aria-hidden>→</span>
                        <select aria-label={`To, handoff ${i + 1}`} className={fieldCls} value={h.to} onChange={(e) => setHandoff(i, { to: e.target.value })}>{draft.steps.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                        <button type="button" onClick={() => update((p) => ({ ...p, handoffs: p.handoffs.filter((_, j) => j !== i) }))} aria-label={`Remove handoff ${i + 1}`} className="rounded-md p-1 text-ink-faint hover:text-failing"><Trash2 size={13} aria-hidden /></button>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <select aria-label={`Kind, handoff ${i + 1}`} className={fieldCls} value={h.kind} onChange={(e) => setHandoff(i, { kind: e.target.value as Handoff["kind"] })}>{STEP_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
                        <input aria-label={`Label, handoff ${i + 1}`} className={fieldCls} maxLength={60} placeholder="Label (optional)" value={h.label ?? ""} onChange={(e) => setHandoff(i, { label: e.target.value || undefined })} />
                      </div>
                      {v && <p className="mt-1.5 text-[10px] text-ink-dim" data-testid={`editor-handoff-status-${h.from}-${h.to}`}>{v.status === "found" && v.verdict ? `Found in the code · ${VERDICT_WORD[v.verdict]}` : STATUS_TEXT[v.status]}{v.note ? `. ${v.note}` : ""}</p>}
                    </li>
                  );
                })}
              </ul>
            </section>
          </aside>

          <div className="relative min-w-0 flex-1" data-testid="editor-canvas">
            <ReactFlowProvider>
              <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: 0.25 }} minZoom={0.3} maxZoom={1.5}
                nodesDraggable={false} nodesConnectable elementsSelectable={false} onConnect={onConnect} proOptions={{ hideAttribution: true }}>
                <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#22304d" />
                <Refit when={`${draft.id}|${nodes.length}|${edges.length}`} />
              </ReactFlow>
            </ReactFlowProvider>
          </div>

          <aside className="flex w-[26rem] shrink-0 flex-col border-l border-line bg-surface/60 text-xs" aria-label="Output">
            <div className="space-y-2 overflow-y-auto p-4" style={{ maxHeight: "38%" }}>
              <h2 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Checks</h2>
              {problems.length === 0 ? <p className="text-ink-dim" data-testid="editor-ok">{preview.process ? "Nothing to fix." : "Checking…"}</p> : <ul className="space-y-1 text-ink-dim" data-testid="editor-problems">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
              {cat.hidden > 0 && <p className="text-ink-faint">{cat.hidden} {cat.hidden === 1 ? "repository is" : "repositories are"} not visible to you, so you cannot pick from {cat.hidden === 1 ? "it" : "them"}.</p>}
            </div>
            <div className="flex min-h-0 flex-1 flex-col border-t border-line p-4">
              <div className="flex items-center gap-2">
                <div role="tablist" aria-label="Output" className="flex gap-1">
                  {(["changes", "file"] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-2 py-1 ${tab === t ? "bg-raised text-ink" : "text-ink-dim hover:text-ink"}`}>{t === "changes" ? "Changes" : ".twin/process.yml"}</button>)}
                </div>
                <button type="button" onClick={() => void copy()} data-testid="editor-copy" className="ml-auto rounded-md border border-line px-2 py-1 text-ink hover:bg-raised">{copied ? "Copied" : "Copy"}</button>
                <button type="button" onClick={download} aria-label="Download process.yml" className="rounded-md border border-line p-1.5 text-ink hover:bg-raised"><Download size={12} aria-hidden /></button>
              </div>
              <div className="mt-2 min-h-0 flex-1 overflow-auto rounded-md bg-void p-2 font-mono text-[11px] leading-relaxed" data-testid={tab === "file" ? "editor-file" : "editor-diff"}>
                {tab === "file" ? <pre className="whitespace-pre-wrap break-words text-ink">{text}</pre> : !changed ? <p className="font-sans text-ink-dim">No changes from the file in the repository.</p> : diff.map((l, i) => (
                  <div key={i} className={l.kind === "add" ? "bg-nominal/15 text-ink" : l.kind === "del" ? "bg-failing/15 text-ink-dim line-through" : "text-ink-faint"}><span aria-hidden className="mr-2 select-none">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>{l.text || " "}</div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-ink-faint">To save it, put this in <span className="font-mono">.twin/process.yml</span> in <span className="font-mono">{cat.home}</span> through a normal commit or pull request. This page never writes to your repository.</p>
            </div>
          </aside>
        </div>
      )}
    </main>
  );
}

const VERDICT_WORD = { match: "Match", compatible: "Compatible", unknown: "Not proven", mismatch: "Mismatch" } as const;
const STATUS_TEXT_STEP = (s: StepView) => ({ found: s.matched ? `Found at ${s.matched}` : "Found", "repo-only": "", "not-found": "Not found in the code", restricted: "Not visible to you", "not-scanned": "Not scanned for data shapes", manual: "A person does this", outside: "Not part of this workspace" }[s.status]);
