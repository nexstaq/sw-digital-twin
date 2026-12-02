"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowLeft, ArrowRight, Bot, Crosshair, GitPullRequest, GitCommitHorizontal, Loader2, ListOrdered, LockKeyhole, ShieldAlert, ShieldCheck, Webhook, WifiOff } from "lucide-react";
import { ancestry } from "@/lib/graph/nav";
import type { TwinGraph } from "@/lib/graph/types";
import type { AgentMatch } from "@/lib/github/agent";
import type { TriageEvent } from "@/lib/security/activity";
import type { GateOverride } from "@/lib/security/gate";
import { posture } from "@/lib/security/map";
import { pathHighlight } from "@/lib/security/paths";
import { securityTriage, type TriageChain, type TriageRow } from "@/lib/security/triage";
import type { Finding, FindingSet } from "@/lib/security/types";
import { useTwin } from "@/lib/store";
import { AgentAllowlist } from "./AgentAllowlist";
import { Canvas } from "./Canvas";
import { FindingPanel } from "./FindingPanel";
import { AgentTokenPanel } from "./AgentTokenPanel";
import { AlertWebhookPanel } from "./AlertWebhookPanel";
import { SecurityGate } from "./SecurityGate";
import { GradeRing, SeverityBadge } from "./securityUi";
import { useSecurity } from "./useSecurity";
import { useTriageFeed } from "./useTriageFeed";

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

/** Who (if anyone) introduced a finding, at a glance (Z0). A low-confidence tag reads differently: we saw an automated account, not which tool. */
function AgentTag({ agent }: { agent: AgentMatch }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${agent.confidence === "high" ? "bg-accent/15 text-accent" : "bg-raised text-ink-faint"}`} title={agent.confidence === "high" ? `Introduced by ${agent.name}` : agent.name}>
      <Bot size={10} aria-hidden /> {agent.name}
    </span>
  );
}

/** One finding row inside a chain or the ungrouped list, with the reasons it was ranked where it is. */
function TriageFinding({ row, onOpen, agent }: { row: TriageRow; onOpen: (f: Finding) => void; agent?: AgentMatch }) {
  const f = row.finding;
  return (
    <button onClick={() => onOpen(f)} className="flex w-full items-start gap-2 rounded-lg bg-raised px-2.5 py-2 text-left hover:ring-1 hover:ring-accent/50">
      <SeverityBadge severity={f.severity} />
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-1.5"><span className="block truncate text-xs text-ink">{f.title}</span>{agent && <AgentTag agent={agent} />}</span>
        <ul className="mt-1 space-y-0.5 text-[11px] leading-snug text-ink-faint">{row.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
      </span>
    </button>
  );
}

/** A chain: the route an outsider could walk, then every finding on it, worst-ranked first. */
function ChainCard({ c, label, active, onShow, onOpen, agentFor }: { c: TriageChain; label: (id: string) => string; active: boolean; onShow: () => void; onOpen: (f: Finding) => void; agentFor: (id: string) => AgentMatch | undefined }) {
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
      {open && <div className="mt-2 space-y-1.5">{c.rows.map((r) => <TriageFinding key={r.finding.id} row={r} onOpen={onOpen} agent={agentFor(r.finding.id)} />)}</div>}
    </li>
  );
}

const timeAgo = (ts: number) => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
};

/** The gate's verdict on a feed entry (Z1): blocked and waiting, or already overridden by a named human. Never a bare pass-through. */
function GateNotice({ e, override, onOverride, overriding }: { e: TriageEvent; override: GateOverride | undefined; onOverride: () => void; overriding: boolean }) {
  if (!e.gate?.blocked) return null;
  const overridden = override?.sha === e.sha;
  return (
    <div className={`mt-1 flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[10px] ${overridden ? "bg-nominal/10 text-nominal" : "bg-failing/10 text-failing"}`}>
      <span className="flex items-center gap-1"><ShieldAlert size={10} aria-hidden /> {overridden ? `Overridden by @${override!.approvedBy}` : `Blocked: ${e.gate.reason}`}</span>
      {!overridden && <button onClick={onOverride} disabled={overriding} className="shrink-0 rounded-full border border-failing/40 px-1.5 py-0.5 font-medium hover:bg-failing/15 disabled:opacity-50">Override</button>}
    </div>
  );
}

/** One line of the live feed: what happened, when, and (only when the finding is still in the loaded set) a way in. */
function FeedEntry({ e, onOpen, canOpen, override, onOverride, overriding }: { e: TriageEvent; onOpen: (id: string) => void; canOpen: (id: string) => boolean; override: GateOverride | undefined; onOverride: () => void; overriding: boolean }) {
  const clickable = e.newIds.some(canOpen);
  const Icon = e.source === "agent-webhook" ? Webhook : e.kind === "pull_request" ? GitPullRequest : GitCommitHorizontal;
  const body = (
    <>
      <Icon size={12} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-1.5"><span className="block text-ink">{e.headline}{e.kind === "pull_request" && e.prNumber ? ` (PR #${e.prNumber})` : ""}</span>{e.agent && <AgentTag agent={e.agent} />}</span>
        <span className="block text-[10px] text-ink-faint">{timeAgo(e.ts)}{e.source === "agent-webhook" ? " · reported directly, not via GitHub" : ""}</span>
        <GateNotice e={e} override={override} onOverride={onOverride} overriding={overriding} />
      </span>
    </>
  );
  return clickable
    ? <button onClick={() => onOpen(e.newIds.find(canOpen)!)} className="flex w-full items-start gap-1.5 rounded-lg bg-raised px-2.5 py-1.5 text-left text-[11px] hover:ring-1 hover:ring-accent/50">{body}</button>
    : <div className="flex items-start gap-1.5 rounded-lg bg-raised px-2.5 py-1.5 text-[11px]">{body}</div>;
}

function Ready({ graph, set, repo, reload }: { graph: TwinGraph; set: FindingSet | null; repo: string; reload: () => Promise<void> }) {
  const [open, setOpen] = useState<Finding | null>(null);
  const t = useMemo(() => securityTriage(graph, set ?? { repo, sha: "", scannedAt: 0, stats: { files: 0, packages: 0, lockfiles: 0 }, warnings: [], findings: [] }), [graph, set, repo]);
  const p = useMemo(() => posture(set?.findings ?? [], !!set), [set]);
  const highlight = useTwin((st) => st.highlight);
  const activeKey = highlight?.mode === "impact" ? t.chains.find((c) => c.path.entry === highlight.focusId && c.path.target === highlight.ids.at(-1))?.key ?? null : null;
  const labelOf = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  // a push's event is persisted, so reloading the findings set picks it up and the ranked list re-sorts in place
  const onFeedEvent = useCallback(() => { void reload(); }, [reload]);
  const feed = useTriageFeed(true, repo, onFeedEvent);

  const locate = (f: Finding) => {
    // the finding's own file maps to a node the same way the Security page does it; triage only needs ancestry for the drawer path
    const id = graph.nodes.find((n) => (n.evidence ?? []).some((e) => e.path === f.path))?.id;
    if (!id) return;
    const s = useTwin.getState();
    s.setPath(ancestry(graph, id));
    s.select(id);
  };
  // a feed entry only carries ids: resolve against the findings already loaded, same as every other click on this page.
  // A PR event's findings were never persisted, so there is nothing to open for one yet — no fake link to data we do not have.
  const openFromFeed = (findingId: string) => {
    const f = set?.findings.find((x) => x.id === findingId);
    if (f) { setOpen(f); locate(f); }
  };
  const canOpenFromFeed = (findingId: string) => !!set?.findings.some((x) => x.id === findingId);
  // which agent (if any) introduced a finding, at a glance: the latest event naming it wins, in case more than one ever does
  const agentByFindingId = useMemo(() => {
    const m = new Map<string, AgentMatch>();
    for (const e of feed.events) if (e.agent) for (const id of e.newIds) m.set(id, e.agent);
    return m;
  }, [feed.events]);
  const agentFor = (id: string) => agentByFindingId.get(id);

  const [overrides, setOverrides] = useState<Record<string, GateOverride>>({});
  const loadOverrides = useCallback(async () => {
    const r = await fetch(`/api/security/gate-override?repo=${encodeURIComponent(repo)}`, { cache: "no-store" });
    const d = (await r.json().catch(() => null)) as { overrides?: Record<string, GateOverride> } | null;
    if (r.ok && d) setOverrides(d.overrides ?? {});
  }, [repo]);
  useEffect(() => { void loadOverrides(); }, [loadOverrides]); // eslint-disable-line react-hooks/set-state-in-effect
  const [overriding, setOverriding] = useState<string | null>(null);
  const override = async (e: TriageEvent) => {
    if (!e.prNumber) return;
    setOverriding(e.id);
    try {
      await fetch("/api/security/gate-override", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, prNumber: e.prNumber, sha: e.sha }) });
      await loadOverrides();
    } finally { setOverriding(null); }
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
        <section aria-label="Activity">
          <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Activity</h3>
          {feed.state.kind === "connecting" && <p role="status" className="text-ink-faint">Connecting…</p>}
          {feed.state.kind === "retrying" && <p role="alert" className="flex items-center gap-1 text-degraded"><WifiOff size={11} aria-hidden /> {feed.state.message}</p>}
          {feed.state.kind === "unavailable" && <p role="alert" className="flex items-center gap-1 text-failing"><WifiOff size={11} aria-hidden /> {feed.state.message}</p>}
          {feed.state.kind === "live" && feed.events.length === 0 && <p role="status" className="text-ink-faint">Live. Nothing has happened yet.</p>}
          {feed.events.length > 0 && (
            <div role="status" className="space-y-1.5">
              {[...feed.events].reverse().slice(0, 20).map((e) => <FeedEntry key={e.id} e={e} onOpen={openFromFeed} canOpen={canOpenFromFeed} override={e.prNumber !== undefined ? overrides[String(e.prNumber)] : undefined} onOverride={() => void override(e)} overriding={overriding === e.id} />)}
            </div>
          )}
        </section>
        {t.chains.length > 0 && (
          <section aria-label="Attack chains">
            <h3 className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint"><ListOrdered size={12} aria-hidden /> Chains, worst first</h3>
            <ul className="space-y-1.5">{t.chains.map((c) => <ChainCard key={c.key} c={c} label={labelOf} active={activeKey === c.key} onShow={() => useTwin.getState().setHighlight(pathHighlight(c.path, graph))} onOpen={(f) => { setOpen(f); locate(f); }} agentFor={agentFor} />)}</ul>
          </section>
        )}
        {t.ungrouped.length > 0 && (
          <section aria-label="Other findings">
            <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Not on a chain</h3>
            <div className="space-y-1.5">{t.ungrouped.map((r) => <TriageFinding key={r.finding.id} row={r} onOpen={(f) => { setOpen(f); locate(f); }} agent={agentFor(r.finding.id)} />)}</div>
          </section>
        )}
        <AgentAllowlist repo={repo} />
        <SecurityGate repo={repo} />
        <AgentTokenPanel repo={repo} />
        <AlertWebhookPanel repo={repo} />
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
  const { state, reload } = useSecurity(repo);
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
    default: return <Ready graph={state.graph} set={state.set} repo={repo} reload={reload} />;
  }
}
