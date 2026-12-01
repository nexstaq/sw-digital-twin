"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { ArrowLeft, ArrowRight, Crosshair, ListOrdered, Loader2, LockKeyhole, ShieldCheck } from "lucide-react";
import { ancestry } from "@/lib/graph/nav";
import type { TwinGraph } from "@/lib/graph/types";
import { posture } from "@/lib/security/map";
import { pathHighlight } from "@/lib/security/paths";
import { securityTriage, type TriageChain, type TriageRow } from "@/lib/security/triage";
import type { Finding, FindingSet } from "@/lib/security/types";
import { useTwin } from "@/lib/store";
import { Canvas } from "./Canvas";
import { FindingPanel } from "./FindingPanel";
import { GradeRing, SeverityBadge } from "./securityUi";
import { useSecurity } from "./useSecurity";

const subscribe = () => () => {};
const repoFromUrl = () => new URLSearchParams(window.location.search).get("repo");

function Message({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-md place-content-center gap-3 px-6 text-center">
      <div className="mx-auto text-ink-faint">{icon}</div>
      <h1 className="text-xl font-semibold">{title}</h1>
      <div className="space-y-2 text-sm text-ink-dim">{children}</div>
    </main>
  );
}

/** One finding row inside a chain or the ungrouped list, with the reasons it was ranked where it is. */
function TriageFinding({ row, onOpen }: { row: TriageRow; onOpen: (f: Finding) => void }) {
  const f = row.finding;
  return (
    <button onClick={() => onOpen(f)} className="flex w-full items-start gap-2 rounded-lg bg-raised px-2.5 py-2 text-left hover:ring-1 hover:ring-accent/50">
      <SeverityBadge severity={f.severity} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs text-ink">{f.title}</span>
        <ul className="mt-1 space-y-0.5 text-[11px] leading-snug text-ink-faint">{row.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
      </span>
    </button>
  );
}

/** A chain: the route an outsider could walk, then every finding on it, worst-ranked first. */
function ChainCard({ c, label, active, onShow, onOpen }: { c: TriageChain; label: (id: string) => string; active: boolean; onShow: () => void; onOpen: (f: Finding) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <li className={`rounded-lg border p-2.5 ${active ? "border-failing/60 bg-failing/10" : "border-line bg-raised"}`}>
      <ol className="flex flex-wrap items-center gap-1 text-[11px]" aria-label="Attack path">
        {c.path.nodes.map((id, i) => (
          <li key={id} className="flex items-center gap-1">
            <span className={`max-w-[9rem] truncate rounded-md px-1.5 py-0.5 font-medium ${i === 0 ? "bg-failing/15 text-failing" : i === c.path.nodes.length - 1 ? "bg-accent/15 text-accent" : "bg-surface text-ink-dim"}`} title={label(id)}>{label(id)}</span>
            {i < c.path.nodes.length - 1 && <ArrowRight size={11} className="text-ink-faint" aria-hidden />}
          </li>
        ))}
      </ol>
      <div className="mt-2 flex items-center justify-between">
        <button onClick={onShow} className="flex items-center gap-1 text-[11px] text-accent hover:underline"><Crosshair size={11} aria-hidden /> Show on map</button>
        <button onClick={() => setOpen((v) => !v)} className="text-[11px] text-ink-faint hover:text-ink">{open ? "Collapse" : `${c.rows.length} finding${c.rows.length === 1 ? "" : "s"}`}</button>
      </div>
      {open && <div className="mt-2 space-y-1.5">{c.rows.map((r) => <TriageFinding key={r.finding.id} row={r} onOpen={onOpen} />)}</div>}
    </li>
  );
}

function Ready({ graph, set, repo }: { graph: TwinGraph; set: FindingSet | null; repo: string }) {
  const [open, setOpen] = useState<Finding | null>(null);
  const t = useMemo(() => securityTriage(graph, set ?? { repo, sha: "", scannedAt: 0, stats: { files: 0, packages: 0, lockfiles: 0 }, warnings: [], findings: [] }), [graph, set, repo]);
  const p = useMemo(() => posture(set?.findings ?? [], !!set), [set]);
  const highlight = useTwin((st) => st.highlight);
  const activeKey = highlight?.mode === "impact" ? t.chains.find((c) => c.path.entry === highlight.focusId && c.path.target === highlight.ids.at(-1))?.key ?? null : null;
  const labelOf = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;

  const locate = (f: Finding) => {
    // the finding's own file maps to a node the same way the Security page does it; triage only needs ancestry for the drawer path
    const id = graph.nodes.find((n) => (n.evidence ?? []).some((e) => e.path === f.path))?.id;
    if (!id) return;
    const s = useTwin.getState();
    s.setPath(ancestry(graph, id));
    s.select(id);
  };

  return (
    <div className="relative">
      <Canvas
        graph={graph} mode="security"
        banner={(
          <div className="flex items-center gap-3" aria-live="polite">
            {set ? <GradeRing posture={p} size={40} /> : <div className="grid h-10 w-10 place-items-center rounded-full border-2 border-dashed border-line text-ink-faint">?</div>}
            <div className="leading-tight"><div className="text-sm font-semibold">Triage</div><div className="text-xs text-ink-dim">{t.chains.length} chain{t.chains.length === 1 ? "" : "s"} · {t.ungrouped.length} other</div></div>
          </div>
        )}
        headerExtra={<a href={`/security?repo=${encodeURIComponent(repo)}`} className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/80 px-2.5 py-1.5 text-xs text-ink-dim hover:text-ink"><ArrowLeft size={13} aria-hidden /> Security</a>}
      />
      <div className="absolute left-4 top-[7.2rem] z-10 flex max-h-[calc(100%-13rem)] w-96 flex-col gap-3 overflow-y-auto rounded-xl border border-line bg-surface/92 p-3 text-xs backdrop-blur" aria-label="Triage">
        {!set && <p className="text-ink-dim">No security scan yet. <a className="text-accent underline" href={`/security?repo=${encodeURIComponent(repo)}`}>Run one on the Security page</a> first.</p>}
        {set && t.chains.length === 0 && t.ungrouped.length === 0 && <p className="text-ink-dim">Nothing to triage: no findings yet.</p>}
        {t.chains.length > 0 && (
          <section aria-label="Attack chains">
            <h3 className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint"><ListOrdered size={12} aria-hidden /> Chains, worst first</h3>
            <ul className="space-y-1.5">{t.chains.map((c) => <ChainCard key={c.key} c={c} label={labelOf} active={activeKey === c.key} onShow={() => useTwin.getState().setHighlight(pathHighlight(c.path, graph))} onOpen={(f) => { setOpen(f); locate(f); }} />)}</ul>
          </section>
        )}
        {t.ungrouped.length > 0 && (
          <section aria-label="Other findings">
            <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Not on a chain</h3>
            <div className="space-y-1.5">{t.ungrouped.map((r) => <TriageFinding key={r.finding.id} row={r} onOpen={(f) => { setOpen(f); locate(f); }} />)}</div>
          </section>
        )}
      </div>
      {open && set && <FindingPanel finding={open} repo={repo} sha={set.sha} onClose={() => setOpen(null)} onLocate={() => locate(open)} />}
    </div>
  );
}

export function TriageView() {
  const repo = useSyncExternalStore(subscribe, repoFromUrl, () => null);
  if (!repo) return <Message icon={<ListOrdered size={32} />} title="Triage">Open a repository from <a className="text-accent underline" href="/repos">your repositories</a> and choose Triage.</Message>;
  return <Loaded repo={repo} />;
}

function Loaded({ repo }: { repo: string }) {
  const { state } = useSecurity(repo);
  const back = `/scan?repo=${encodeURIComponent(repo)}`;
  switch (state.kind) {
    case "loading": return <main className="grid min-h-dvh place-items-center text-ink-dim"><Loader2 className="animate-spin" aria-label="Loading" /></main>;
    case "forbidden": return (
      <Message icon={<LockKeyhole size={32} />} title="Triage is for maintainers">
        <p role="alert">{state.message}</p>
        <a className="text-accent underline" href={`/signin?returnTo=${encodeURIComponent(`/triage?repo=${repo}`)}`}>Sign in with GitHub</a>
      </Message>
    );
    case "nomap": return <Message icon={<ShieldCheck size={32} />} title="Map the repository first"><p>Triage reads the map to find attack chains, so it needs one.</p><a className="text-accent underline" href={back}>Map {repo}</a></Message>;
    case "error": return <Message icon={<ShieldCheck size={32} />} title="Couldn't load"><p role="alert">{state.message}</p></Message>;
    default: return <Ready graph={state.graph} set={state.set} repo={repo} />;
  }
}
