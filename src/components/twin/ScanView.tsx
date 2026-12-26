"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Bot, Gauge, Waypoints, ListOrdered, Loader2, ScanSearch, Settings, ShieldCheck, TriangleAlert } from "lucide-react";
import { streamSse } from "@/lib/sse";
import { applyOverrides } from "@/lib/graph/overrides";
import type { TwinGraph } from "@/lib/graph/types";
import type { IngestEvent, Stats } from "@/lib/ingest/types";
import { useTwin } from "@/lib/store";
import { Canvas } from "./Canvas";
import { HiddenPanel } from "./HiddenPanel";
import { NodeEditor } from "./NodeEditor";
import { SessionButton } from "./SessionButton";
import { SharePanel } from "./SharePanel";
import { SourcesPanel } from "./SourcesPanel";
import { useConnectors, useMappings } from "./useConnectors";
import { useHealthView } from "./useHealthView";
import { useLiveActivity } from "./useLiveActivity";
import { useLiveAgents, type Replay } from "./useLiveAgents";
import { SessionImpactCard } from "../impact/SessionImpactCard";
import { sessionImpact } from "@/lib/impact/impact";
import { provenance as provenanceOf } from "@/lib/provenance/provenance";
import { operationLines } from "@/lib/broadcast/operations";
import { OperationsTicker } from "../broadcast/OperationsTicker";
import { AgentLegend } from "../provenance/AgentLegend";
import { nowLine } from "@/lib/live/narrate";
import { FlowPanel } from "../flow/FlowPanel";
import { OperationsPanel } from "../ops/OperationsPanel";
import { SessionReplay } from "./SessionReplay";
import { LiveAgentsPanel } from "./LiveAgentsPanel";
import { ChangeFeed } from "./ChangeFeed";
import { useFindings } from "./useFindings";
import { scoreEdges } from "@/lib/security/edges";
import { jumpTarget } from "@/lib/live/changes";
import { useLiveHealth, type LiveState } from "./useLiveHealth";
import { useOverrides } from "./useOverrides";

const ACTIVITY_WINDOW_KEY = "twin:activityWindowMin";
const ACTIVITY_WINDOWS = [5, 10, 30] as const;
const readActivityWindow = (): number => { try { const v = Number(localStorage.getItem(ACTIVITY_WINDOW_KEY)); return ACTIVITY_WINDOWS.includes(v as never) ? v : 10; } catch { return 10; } };

const EXAMPLES = ["fastapi/full-stack-fastapi-template", "t3-oss/create-t3-turbo", "vercel/nextjs-subscription-payments"];

function LiveDot({ live }: { live: LiveState }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t); }, []);
  if (live.kind === "live") {
    const s = Math.max(0, Math.round((now - live.at) / 1000));
    return <div className="flex items-center gap-1.5 text-nominal"><span className="h-1.5 w-1.5 rounded-full bg-nominal" aria-hidden />Live from GitHub · updated {s < 60 ? `${s}s` : `${Math.round(s / 60)}m`} ago</div>;
  }
  if (live.kind === "connecting") return <div className="text-ink-faint">Connecting to GitHub for live health…</div>;
  return <div className="flex gap-1.5 text-degraded"><TriangleAlert size={12} className="mt-0.5 shrink-0" />{live.message}</div>;
}

/** How recently an agent touched a block (Z4), and for how long the map keeps glowing about it; a per-viewer display preference, not a server setting. */
function ActivityWindowPicker({ minutes, onChange }: { minutes: number; onChange: (m: number) => void }) {
  return (
    <label className="mt-2 flex items-center gap-1.5 text-ink-dim">
      <Bot size={12} aria-hidden /> Agent activity for
      <select value={minutes} onChange={(e) => onChange(Number(e.target.value))} className="rounded-md border border-line bg-surface px-1 py-0.5 text-ink">
        {ACTIVITY_WINDOWS.map((m) => <option key={m} value={m}>{m}m</option>)}
      </select>
    </label>
  );
}

function LiveCanvas({ graph: scanned, repo, running, progress, warnings }: { graph: TwinGraph; repo: string; running: boolean; progress: Progress | null; warnings: string[] }) {
  const { overrides, canEdit, edit, error: editError } = useOverrides(repo);
  const graph = useMemo(() => applyOverrides(scanned, overrides), [scanned, overrides]);
  const { signals, live } = useLiveHealth(!running, repo);
  const { mappings, confirm, forget, shared } = useMappings(repo);
  const { status, proposals } = useConnectors(repo, graph, mappings, !running);
  const { graph: healthGraph, incident, anchor } = useHealthView(graph, signals, mappings);
  const [activityWindow, setActivityWindow] = useState(10);
  useEffect(() => { setActivityWindow(readActivityWindow()); }, []); // eslint-disable-line react-hooks/set-state-in-effect
  const setAndSaveWindow = (m: number) => { setActivityWindow(m); try { localStorage.setItem(ACTIVITY_WINDOW_KEY, String(m)); } catch { /* private mode */ } };
  // the live feed carries findings, so only maintainers (push access) get the overlay, same access rule as the Triage page itself
  const triageMarks = useLiveActivity(canEdit && !running, repo, activityWindow * 60_000);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [showFlow, setShowFlow] = useState(false);
  const [showOps, setShowOps] = useState(false);
  const liveAgents = useLiveAgents(canEdit && !running, repo, healthGraph, replay);
  const g = liveAgents.graph; // scanned map + the agent's uncommitted work, display only
  // L3: how secure each connection is, on the map as shown (so a link an agent just added is rated the moment it appears)
  const { set: findingSet } = useFindings(canEdit && !running, repo);
  const edgeRisks = useMemo(() => scoreEdges(g, findingSet), [g, findingSet]);
  const provenance = useMemo(() => provenanceOf(liveAgents.events, g), [liveAgents.events, g]);
  const files = liveAgents.files;
  const ops = useMemo(() => operationLines(liveAgents.events, g), [liveAgents.events, g]);
  const impact = useMemo(() => sessionImpact(liveAgents.events, g, edgeRisks), [liveAgents.events, g, edgeRisks]);
  // L2: fly to a block (opens every level above it, the same move the GO / NO-GO banner makes), by hand or in Follow mode
  const jump = useCallback((id: string) => {
    const t = jumpTarget(g, id);
    if (!t) return;
    const tw = useTwin.getState();
    tw.setHighlight(null); tw.setPath(t.path); tw.select(t.select); tw.setFocus(t.select);
  }, [g]);
  const jumpRef = useRef(jump);
  useEffect(() => { jumpRef.current = jump; }, [jump]);
  const [follow, setFollow] = useState(false);
  const newest = liveAgents.feed.find((e) => e.ts > 0);
  const newestKey = newest ? `${newest.id}:${newest.ts}` : "";
  const followedKey = useRef("");
  const lastJumpAt = useRef(0);
  useEffect(() => {
    if (!follow) { followedKey.current = ""; return; }
    if (!newest || newestKey === followedKey.current) return;
    // at most one move every 2.5 s, so a burst of edits glides instead of whipping around; the last one always lands
    const t = setTimeout(() => { followedKey.current = newestKey; lastJumpAt.current = Date.now(); jumpRef.current(newest.nodeId); }, Math.max(0, lastJumpAt.current + 2_500 - Date.now()));
    return () => clearTimeout(t);
  }, [follow, newest, newestKey]);
  // an agent editing a block right now outranks what a past push said about it
  const activity = useMemo(() => new Map([...triageMarks, ...liveAgents.marks]), [triageMarks, liveAgents.marks]);
  return (
    <div className="relative">
      <Canvas graph={g} incident={incident} anchor={anchor} activity={activity} changes={liveAgents.changes} provenance={provenance} files={files} onJump={jump} workNow={replay?.t} edgeRisks={edgeRisks}
        nodeEditor={canEdit ? (node) => node.provisional ? null : <NodeEditor key={node.id} node={node} current={overrides[node.id]} onSave={(o) => void edit(node.id, o)} error={editError} /> : undefined}
        headerExtra={<>{g.workspace && <a href={`/workspace/process?home=${encodeURIComponent(repo)}`} data-testid="open-process" className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/80 px-2.5 py-1.5 text-xs text-ink-dim hover:text-ink"><Waypoints size={13} aria-hidden /> Process</a>}{canEdit && <a href={`/security?repo=${encodeURIComponent(repo)}`} className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/80 px-2.5 py-1.5 text-xs text-ink-dim hover:text-ink"><ShieldCheck size={13} aria-hidden /> Security</a>}{canEdit && <a href={`/triage?repo=${encodeURIComponent(repo)}`} className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/80 px-2.5 py-1.5 text-xs text-ink-dim hover:text-ink"><ListOrdered size={13} aria-hidden /> Triage</a>}{canEdit && <a href={`/settings?repo=${encodeURIComponent(repo)}`} className="flex items-center gap-1.5 rounded-lg border border-line bg-surface/80 px-2.5 py-1.5 text-xs text-ink-dim hover:text-ink"><Settings size={13} aria-hidden /> Access</a>}{canEdit && <HiddenPanel scanned={scanned} overrides={overrides} onEdit={(id, o) => void edit(id, o)} />}{canEdit && <SharePanel repo={repo} />}<SourcesPanel status={status} proposals={proposals} graph={graph} onConfirm={confirm} onForget={forget} shared={shared} /><SessionButton /></>} />
      <div className="pointer-events-auto absolute bottom-14 left-4 top-[7.2rem] z-10 w-72 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface/90 p-3 text-xs backdrop-blur">
        <div className="flex items-center gap-2 text-ink">
          {running ? <Loader2 size={13} className="animate-spin text-accent" /> : <ScanSearch size={13} className="text-nominal" />}
          <span className="font-medium">{progress?.message}</span>
        </div>
        <div className="mt-2 h-1 overflow-hidden rounded bg-raised"><div className="h-full bg-accent transition-all duration-500" style={{ width: `${progress?.pct ?? 0}%` }} /></div>
        {progress?.stats && <div className="mt-2 font-mono text-ink-dim">{progress.stats.nodes} nodes · {progress.stats.edges} links · {progress.stats.files} files</div>}
        {!running && warnings.map((w) => <div key={w} className="mt-1.5 flex gap-1.5 text-degraded"><TriangleAlert size={12} className="mt-0.5 shrink-0" />{w}</div>)}
        {!running && <div className="mt-2"><LiveDot live={live} /></div>}
        {!running && canEdit && <LiveAgentsPanel roster={liveAgents.roster} connected={liveAgents.connected} ghost={liveAgents.ghost} repo={repo} />}
        {!running && canEdit && <AgentLegend agents={liveAgents.roster.filter((r) => r.state !== "done").map((r) => r.name)} />}
        {!running && canEdit && <OperationsTicker lines={ops} onJump={jump} />}
        {!running && canEdit && (
          <div className="pointer-events-auto mt-2 border-t border-line pt-2">
            <button type="button" onClick={() => { setShowFlow((v) => !v); setShowOps(false); }} aria-pressed={showFlow} className={`flex items-center gap-1.5 ${showFlow ? "text-accent" : "text-ink-dim hover:text-ink"}`}>
              <Waypoints size={12} aria-hidden /> Build flow {showFlow ? "on" : "off"}
            </button>
            {g.workspace && <a href={`/workspace?home=${encodeURIComponent(repo)}`} className="mt-1.5 flex items-center gap-1.5 text-ink-dim hover:text-ink"><Gauge size={12} aria-hidden /> Workspace: {g.workspace.apps.length} {g.workspace.apps.length === 1 ? "app" : "apps"}</a>}
            {g.workspace && <a href={`/workspace/process?home=${encodeURIComponent(repo)}`} className="mt-1.5 flex items-center gap-1.5 text-ink-dim hover:text-ink"><Waypoints size={12} aria-hidden /> Process and handoffs</a>}
            <button type="button" onClick={() => { setShowOps((v) => !v); setShowFlow(false); }} aria-pressed={showOps} className={`mt-1.5 flex items-center gap-1.5 ${showOps ? "text-accent" : "text-ink-dim hover:text-ink"}`}>
              <Gauge size={12} aria-hidden /> Operations {showOps ? "on" : "off"}
            </button>
          </div>
        )}
        {!running && canEdit && <SessionReplay repo={repo} replay={replay} onReplay={setReplay} />}
        {!running && canEdit && <ChangeFeed feed={liveAgents.feed} onJump={jump} follow={follow} onFollow={setFollow} risks={edgeRisks} />}
        {!running && canEdit && <SessionImpactCard impact={impact} onJump={jump} replaying={replay !== null} />}
        {!running && canEdit && <div className="pointer-events-auto"><ActivityWindowPicker minutes={activityWindow} onChange={setAndSaveWindow} /></div>}
        {!running && g.story && <div className="mt-1 text-ink-faint">{g.story.source === "ai" ? `Descriptions written by AI (${g.story.model}) and checked against the code.` : "Descriptions are auto-generated from the analysis."}</div>}
      </div>
      {!running && canEdit && <NowPill text={replay ? null : nowLine(liveAgents.roster)} />}
      {!running && canEdit && showOps && <OperationsPanel repo={repo} onClose={() => setShowOps(false)} />}
      {!running && canEdit && showFlow && <FlowPanel events={replay ? replay.events : liveAgents.events} graph={g} cursor={replay?.t} onJump={jump} onClose={() => setShowFlow(false)} />}
    </div>
  );
}

/** One plain sentence at the top of the map for what is happening right now. Silent when nothing is. */
function NowPill({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div role="status" aria-live="polite" className="pointer-events-none absolute left-1/2 top-3 z-10 max-w-[min(42rem,60%)] -translate-x-1/2">
      <div className="change-in flex items-center gap-2 truncate rounded-full border border-accent/50 bg-surface/95 px-3.5 py-1.5 text-xs text-ink shadow-lg backdrop-blur">
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden><span className="pulse-ring absolute inline-flex h-full w-full rounded-full bg-accent" /><span className="relative inline-flex h-2 w-2 rounded-full bg-accent" /></span>
        <span className="truncate">{text}</span>
      </div>
    </div>
  );
}

interface Progress { stage: string; message: string; pct: number; stats?: Stats }

export function ScanView() {
  const [input, setInput] = useState("");
  const [graph, setGraph] = useState<TwinGraph | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [repoName, setRepoName] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const start = useCallback((repo: string) => {
    abortRef.current?.abort();
    setError(null); setWarnings([]); setGraph(null); setRunning(true); setRepoName(repo);
    setProgress({ stage: "clone", message: "Starting…", pct: 2 });
    useTwin.getState().setPath([]);
    window.history.replaceState(null, "", `/scan?repo=${encodeURIComponent(repo)}`);

    const ctl = new AbortController();
    abortRef.current = ctl;
    let finished = false;
    const onData = (data: string) => {
      const ev = JSON.parse(data) as IngestEvent;
      if (ev.type === "stage") setProgress((p) => ({ ...p, stage: ev.stage, message: ev.message, pct: ev.pct }));
      else if (ev.type === "graph") { setGraph(ev.graph); setProgress((p) => (p ? { ...p, stats: ev.stats } : p)); }
      else if (ev.type === "done") {
        finished = true;
        setGraph(ev.graph); setWarnings(ev.warnings); setRunning(false);
        setProgress({ stage: "done", message: `Mapped in ${(ev.ms / 1000).toFixed(1)}s`, pct: 100, stats: ev.stats });
      } else if (ev.type === "error") { finished = true; setError(ev.message); setRunning(false); }
    };
    streamSse(`/api/scan?repo=${encodeURIComponent(repo)}`, onData, ctl.signal)
      .then(() => { if (!finished && !ctl.signal.aborted) { setError("The scanner stopped unexpectedly. Try again."); setRunning(false); } })
      .catch(() => { if (!ctl.signal.aborted) { setError("Lost connection to the scanner."); setRunning(false); } });
  }, []);

  // /scan?repo=owner/name auto-starts, so scans are linkable
  useEffect(() => {
    const repo = new URLSearchParams(window.location.search).get("repo");
    if (repo) { setInput(repo); start(repo); } // eslint-disable-line react-hooks/set-state-in-effect
    return () => abortRef.current?.abort();
  }, [start]);

  if (graph && graph.nodes.length > 0) {
    return <LiveCanvas graph={graph} repo={repoName} running={running} progress={progress} warnings={warnings} />;
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Map any GitHub repo</h1>
        <p className="mt-2 text-ink-dim">Paste a public repository. We read its workflows, infrastructure and code, and draw how it is built and run.</p>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (input.trim()) start(input.trim()); }} className="flex gap-2">
        <input
          value={input} onChange={(e) => setInput(e.target.value)} disabled={running} autoFocus spellCheck={false}
          placeholder="owner/repo or https://github.com/owner/repo" aria-label="GitHub repository"
          className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-4 py-3 font-mono text-sm outline-none placeholder:text-ink-faint focus:border-accent"
        />
        <button disabled={running || !input.trim()} className="flex items-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-medium text-void disabled:opacity-50">
          {running ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />} Map it
        </button>
      </form>
      {running && progress && (
        <div role="status" className="space-y-2">
          <div className="h-1 overflow-hidden rounded bg-raised"><div className="h-full bg-accent transition-all duration-500" style={{ width: `${progress.pct}%` }} /></div>
          <p className="text-sm text-ink-dim">{progress.message}</p>
        </div>
      )}
      {error && (
        <div role="alert" className="flex gap-2 rounded-xl border border-failing/50 bg-failing/10 p-3 text-sm text-failing">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <div>
            {error}
            {/sign in/i.test(error) && (
              <>
                <a href={`/signin?returnTo=${encodeURIComponent(`/scan?repo=${input.trim()}`)}`} className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 font-medium text-void no-underline" data-testid="scan-signin">Sign in with GitHub</a>
                <span className="mt-2 block text-xs text-ink-dim">You&apos;ll come straight back and this repository will be mapped. Only repositories your GitHub account can read are shown to you.</span>
              </>
            )}
          </div>
        </div>
      )}
      {graph && graph.nodes.length === 0 && !running && !error && (
        <p className="rounded-xl border border-degraded/50 bg-degraded/10 p-3 text-sm text-degraded">{warnings[0] ?? "Nothing recognisable was found in this repository."}</p>
      )}
      <div className="flex flex-wrap gap-2 text-xs text-ink-dim">
        Try: {EXAMPLES.map((ex) => (
          <button key={ex} onClick={() => { setInput(ex); start(ex); }} disabled={running} className="rounded-full border border-line px-2.5 py-1 font-mono hover:text-ink disabled:opacity-50">{ex}</button>
        ))}
      </div>
    </main>
  );
}
