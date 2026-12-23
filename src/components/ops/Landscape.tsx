"use client";

import "@xyflow/react/dist/style.css";
import { Background, BackgroundVariant, EdgeLabelRenderer, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import { ArrowLeft, EyeOff, Loader2, Lock } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CrossLink } from "@/lib/workspace/links";
import { BOX_H, BOX_W, leavePoint, placeApps } from "@/lib/workspace/layout";

const subscribe = () => () => {};
const homeFromUrl = () => new URLSearchParams(window.location.search).get("home");

interface AppInfo { id: string; name: string; owner?: string; criticality: 1 | 2 | 3; environments: { name: string; url?: string }[]; repos: { repo: string; status: string }[] }
interface LinksData { name: string; home: string; apps: AppInfo[]; links: CrossLink[]; canEdit: boolean; hidden: number; partial: boolean }
type Ops = Record<string, { usersNow: number | null }>;

const CRIT = { 1: "low", 2: "normal", 3: "critical" } as const;
const COLOR = { declared: "#a78bfa", confirmed: "#2dd4a0", runtime: "#4da3ff", code: "#f5b83d", rejected: "#8fa0ba" };
const kindOf = (l: CrossLink): keyof typeof COLOR => (l.status === "declared" ? "declared" : l.status === "confirmed" ? "confirmed" : l.status === "rejected" ? "rejected" : l.sources.includes("runtime") ? "runtime" : "code");
const STATUS_TEXT: Record<keyof typeof COLOR, string> = { declared: "Declared by a person", confirmed: "Confirmed by a person", runtime: "Seen in traces, not yet reviewed", code: "Found in the code, not yet reviewed", rejected: "Rejected by a person" };
const slug = (id: string) => id.replace(/[^a-z0-9]+/gi, "-");
const when = (t: number) => new Date(t).toLocaleString();

// ------------------------------------------------------------------ nodes and edges
interface AppData extends Record<string, unknown> { app: AppInfo; users: number | null; active: boolean }
function AppNode({ data }: NodeProps<Node<AppData>>) {
  const { app, users, active } = data;
  const hiddenAll = app.repos.every((r) => r.status === "restricted");
  return (
    <div style={{ width: BOX_W, height: BOX_H }} data-testid={`landscape-app-${app.id}`}
      className={`overflow-hidden rounded-xl border bg-surface p-3.5 shadow-lg ${active ? "border-accent" : "border-line"}`}>
      <Handle type="target" position={Position.Top} style={{ opacity: 0, left: "50%", top: "50%" }} isConnectable={false} />
      <Handle type="source" position={Position.Top} style={{ opacity: 0, left: "50%", top: "50%" }} isConnectable={false} />
      <div className="flex items-baseline gap-2">
        <span className="truncate text-sm font-semibold text-ink">{app.name}</span>
        <span className="rounded-full bg-raised px-1.5 py-0.5 text-[10px] text-ink-dim">{CRIT[app.criticality]}</span>
      </div>
      {hiddenAll ? (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-dim"><EyeOff size={12} aria-hidden /> Not visible to you</p>
      ) : (
        <>
          <div className="mt-1.5 text-[11px] text-ink-faint">{users === null ? "no user count" : <><span className="font-mono text-sm text-accent">{users}</span> users now</>}</div>
          <ul className="mt-2 space-y-0.5 text-[11px]">
            {app.repos.slice(0, 3).map((r) => (
              <li key={r.repo} className="flex items-center gap-1 truncate font-mono text-ink-dim">
                {r.status === "restricted" ? <Lock size={10} aria-hidden /> : <span className="h-1 w-1 rounded-full bg-nominal" aria-hidden />}
                <span className="truncate">{r.status === "restricted" ? "hidden repository" : r.repo}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-2 truncate text-[10px] text-ink-faint">{app.environments.map((e) => e.name).join(" · ") || "no environment declared"}{app.owner ? ` · owner ${app.owner}` : ""}</div>
    </div>
  );
}

interface LinkData extends Record<string, unknown> { link: CrossLink; from: { x: number; y: number }; to: { x: number; y: number }; offset: number; selected: boolean }
function LinkEdge({ data }: EdgeProps<Edge<LinkData>>) {
  const { link, from, to, offset, selected } = data!;
  const a = leavePoint(from, to), b = leavePoint(to, from);
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const cx = (a.x + b.x) / 2 + (-dy / len) * offset, cy = (a.y + b.y) / 2 + (dx / len) * offset;
  const col = COLOR[kindOf(link)];
  const dash = link.inferred && link.status === "detected" ? "6 5" : undefined;
  const ang = Math.atan2(b.y - cy, b.x - cx);
  const tip = (r: number, da: number) => `${b.x - Math.cos(ang + da) * r},${b.y - Math.sin(ang + da) * r}`;
  const d = `M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`;
  const lx = (a.x + 2 * cx + b.x) / 4, ly = (a.y + 2 * cy + b.y) / 4;
  return (
    <>
      <path d={d} fill="none" stroke="transparent" strokeWidth={16} style={{ pointerEvents: "stroke", cursor: "pointer" }} />
      <path d={d} fill="none" stroke={col} strokeWidth={selected ? 3.5 : 2} strokeDasharray={dash} />
      <polygon points={`${b.x},${b.y} ${tip(11, 0.4)} ${tip(11, -0.4)}`} fill={col} />
      <EdgeLabelRenderer>
        <div style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, borderColor: col }} data-testid={`landscape-edge-${slug(link.id)}`}
          className="pointer-events-none absolute rounded-full border bg-void/90 px-2 py-0.5 text-[10px] text-ink">{link.label}</div>
      </EdgeLabelRenderer>
    </>
  );
}
const nodeTypes = { app: AppNode };
const edgeTypes = { link: LinkEdge };

// ------------------------------------------------------------------ the page
export function Landscape() {
  const home = useSyncExternalStore(subscribe, homeFromUrl, () => null);
  const [data, setData] = useState<LinksData | null>(null);
  const [ops, setOps] = useState<Ops>({});
  const [error, setError] = useState<string | null>(null);
  const [linkId, setLinkId] = useState<string | null>(null);

  const [tick, setTick] = useState(0); // bumped after a decision so the page re-reads immediately
  useEffect(() => {
    if (!home) return;
    let alive = true;
    const h = encodeURIComponent(home);
    const run = () => Promise.all([fetch(`/api/workspace/links?home=${h}`), fetch(`/api/workspace/operations?home=${h}`)]).then(async ([l, o]) => {
      const lj = await l.json().catch(() => ({}));
      if (!alive) return;
      if (!l.ok) { setError(lj.error ?? "Could not load the workspace."); return; }
      const oj = o.ok ? await o.json().catch(() => null) : null;
      if (!alive) return;
      setError(null); setData(lj);
      setOps(Object.fromEntries((oj?.apps ?? []).map((a: { id: string; usersNow: number | null }) => [a.id, { usersNow: a.usersNow }])));
    }).catch(() => { if (alive) setError("Could not load the workspace."); });
    void run();
    const t = setInterval(run, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, [home, tick]);
  const load = useCallback(async () => { setTick((t) => t + 1); }, []);

  const links = useMemo(() => data?.links ?? [], [data]);
  const shown = useMemo(() => links.filter((l) => l.status !== "rejected"), [links]);
  const selected = links.find((l) => l.id === linkId) ?? null;

  const centres = useMemo(() => {
    const pos = placeApps(data?.apps.length ?? 0);
    return new Map((data?.apps ?? []).map((a, i) => [a.id, pos[i]]));
  }, [data]);
  const nodes: Node<AppData>[] = useMemo(() => (data?.apps ?? []).map((app) => {
    const c = centres.get(app.id)!;
    return { id: app.id, type: "app", position: { x: c.x - BOX_W / 2, y: c.y - BOX_H / 2 }, width: BOX_W, height: BOX_H, draggable: false, selectable: false, data: { app, users: ops[app.id]?.usersNow ?? null, active: !!selected && (selected.from === app.id || selected.to === app.id) } };
  }), [data, centres, ops, selected]);
  const edges: Edge<LinkData>[] = useMemo(() => shown.filter((l) => centres.has(l.from) && centres.has(l.to)).map((l) => {
    const reverse = shown.some((o) => o.from === l.to && o.to === l.from);
    const sameDirection = shown.filter((o) => o.from === l.from && o.to === l.to);
    const off = (reverse ? (l.from < l.to ? 70 : -70) : 0) + (sameDirection.length > 1 ? (sameDirection.indexOf(l) - (sameDirection.length - 1) / 2) * 50 : 0);
    return { id: l.id, type: "link", source: l.from, target: l.to, data: { link: l, from: centres.get(l.from)!, to: centres.get(l.to)!, offset: off, selected: l.id === linkId } };
  }), [shown, centres, linkId]);

  return (
    <main className="flex h-dvh w-full flex-col" data-testid="landscape">
      <header className="flex shrink-0 items-center gap-4 border-b border-line bg-void px-5 py-3">
        <a href={home ? `/workspace?home=${encodeURIComponent(home)}` : "/repos"} className="inline-flex items-center gap-1.5 text-xs text-ink-dim hover:text-ink"><ArrowLeft size={12} aria-hidden /> Operations</a>
        <div>
          <h1 className="text-sm font-semibold text-ink">{data?.name ?? "Landscape"}</h1>
          <p className="text-[11px] text-ink-faint">Applications and how they connect. Every link says how we know.</p>
        </div>
        {home && <a href={`/workspace/process?home=${encodeURIComponent(home)}`} className="rounded-lg border border-line px-2.5 py-1 text-xs text-accent hover:bg-raised" data-testid="to-process">Process: what each handoff sends</a>}
        {data && data.hidden > 0 && <span className="ml-auto rounded-full bg-raised px-2.5 py-1 text-[11px] text-ink-dim" data-testid="landscape-hidden">{data.hidden} {data.hidden === 1 ? "repository" : "repositories"} not visible to you</span>}
      </header>

      {!home && <p className="grid flex-1 place-content-center text-sm text-ink-dim">Open a workspace from its home repository: <span className="font-mono">/workspace/landscape?home=owner/name</span>.</p>}
      {home && !data && !error && <p className="grid flex-1 place-content-center text-sm text-ink-dim"><span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</span></p>}
      {error && <p className="grid flex-1 place-content-center px-6 text-center text-sm text-ink-dim" role="alert" data-testid="landscape-error">{error}</p>}

      {data && (
        <div className="flex min-h-0 flex-1">
          <aside className="w-72 shrink-0 overflow-y-auto border-r border-line bg-surface/60 p-3 text-xs" aria-label="Links to review">
            <Queue links={links} selectedId={linkId} onPick={setLinkId} />
          </aside>
          <div className="relative min-w-0 flex-1">
            <ReactFlowProvider>
              <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: 0.3 }} minZoom={0.3} maxZoom={1.5}
                nodesDraggable={false} nodesConnectable={false} proOptions={{ hideAttribution: true }}
                onEdgeClick={(_, e) => setLinkId(e.id)} onPaneClick={() => setLinkId(null)}>
                <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#22304d" />
                <Refit when={`${linkId ?? ""}|${nodes.length}`} />
              </ReactFlow>
            </ReactFlowProvider>
          </div>
          {selected && (
            <aside className="w-96 shrink-0 overflow-y-auto border-l border-line bg-surface/60 p-4 text-xs" aria-label="Link details" data-testid="link-details">
              <Details key={selected.id} link={selected} apps={data.apps} canEdit={data.canEdit} home={data.home} onClose={() => setLinkId(null)} onChanged={load} />
            </aside>
          )}
        </div>
      )}
    </main>
  );
}

/** The map area changes width when the details panel opens or closes; fit the boxes into what is left. */
function Refit({ when }: { when: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => { const t = setTimeout(() => void fitView({ padding: 0.3, duration: 200 }), 60); return () => clearTimeout(t); }, [when, fitView]);
  return null;
}

function Legend() {
  const rows: [keyof typeof COLOR, string][] = [["confirmed", "Confirmed by a person"], ["declared", "Declared in the file"], ["runtime", "Seen in traces"], ["code", "Found in the code"]];
  return (
    <ul className="mt-3 space-y-1 border-t border-line pt-3 text-[11px] text-ink-dim" aria-label="Legend">
      {rows.map(([k, t]) => <li key={k} className="flex items-center gap-2"><span className="h-0.5 w-5 rounded" style={{ background: COLOR[k] }} aria-hidden />{t}</li>)}
      <li className="flex items-center gap-2"><span className="h-0 w-5 border-t-2 border-dashed" style={{ borderColor: COLOR.code }} aria-hidden />A guess (inferred)</li>
    </ul>
  );
}

function Queue({ links, selectedId, onPick }: { links: CrossLink[]; selectedId: string | null; onPick: (id: string) => void }) {
  const review = links.filter((l) => l.status === "detected");
  const rest = links.filter((l) => l.status === "confirmed" || l.status === "declared");
  const rejected = links.filter((l) => l.status === "rejected");
  const item = (l: CrossLink) => (
    <li key={l.id}>
      <button type="button" onClick={() => onPick(l.id)} data-testid={`landscape-link-${slug(l.id)}`}
        className={`w-full rounded-lg px-2 py-1.5 text-left hover:bg-raised ${l.id === selectedId ? "bg-raised" : ""}`}>
        <div className="flex items-center gap-1.5 text-ink"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR[kindOf(l)] }} aria-hidden /><span className="truncate">{l.from} → {l.to}</span><span className="ml-auto text-[10px] text-ink-faint">{l.label}</span></div>
      </button>
    </li>
  );
  return (
    <>
      <h2 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">To review ({review.length})</h2>
      {review.length ? <ul className="mt-1 space-y-0.5">{review.map(item)}</ul> : <p className="mt-1 text-ink-dim">Nothing waiting. Links found in the code or traces appear here for you to confirm or reject.</p>}
      {rest.length > 0 && <><h2 className="mt-3 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Confirmed or declared ({rest.length})</h2><ul className="mt-1 space-y-0.5">{rest.map(item)}</ul></>}
      {rejected.length > 0 && <><h2 className="mt-3 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Rejected ({rejected.length})</h2><ul className="mt-1 space-y-0.5 opacity-70">{rejected.map(item)}</ul></>}
      {links.length === 0 && <p className="mt-2 text-ink-dim">No links found yet. We look for a call in one application&apos;s code, or in its traces, to another application&apos;s declared address. You can also state one in <span className="font-mono">.twin/workspace.yml</span> under <span className="font-mono">links:</span>.</p>}
      <Legend />
    </>
  );
}

function Details({ link, apps, canEdit, home, onClose, onChanged }: { link: CrossLink; apps: AppInfo[]; canEdit: boolean; home: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const [label, setLabel] = useState(link.label);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = (id: string) => apps.find((a) => a.id === id)?.name ?? id;
  const kind = kindOf(link);
  const decide = async (status: "confirmed" | "rejected" | "clear") => {
    setBusy(true); setErr(null);
    const res = await fetch("/api/workspace/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ home, id: link.id, status, label: status === "confirmed" && label.trim() && label.trim() !== link.label ? label.trim() : undefined }) });
    if (!res.ok) setErr((await res.json().catch(() => ({}))).error ?? "Could not save that.");
    else await onChanged();
    setBusy(false);
  };
  return (
    <div>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-ink">{name(link.from)} → {name(link.to)}</h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-ink-dim" data-testid="link-status"><span className="h-2 w-2 rounded-full" style={{ background: COLOR[kind] }} aria-hidden />{STATUS_TEXT[kind]}{link.inferred && link.status === "detected" ? " (a guess)" : ""}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="text-ink-faint hover:text-ink">✕</button>
      </div>

      <section className="mt-3" data-testid="link-evidence">
        <h3 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">How we know</h3>
        <ul className="mt-1.5 space-y-1.5">
          {link.evidence.map((e, i) => (
            <li key={i} className="rounded-md bg-raised p-2">
              <div className="text-ink">{e.note}</div>
              {e.path && <div className="mt-0.5 truncate font-mono text-[10px] text-ink-faint">{e.repo}: {e.path}{e.lines ? `:${e.lines}` : ""}</div>}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-ink-dim">Confidence {link.confidence} · {link.sources.join(" + ")}{link.calls ? ` · ${link.calls} calls in 24 h` : ""}{link.lastSeen ? `, last ${when(link.lastSeen)}` : ""}</p>
      </section>

      {link.decidedBy && link.decidedAt && <p className="mt-3 rounded-md bg-raised px-2 py-1.5 text-ink-dim" data-testid="link-audit">{link.status === "rejected" ? "Rejected" : "Confirmed"} by <span className="text-ink">{link.decidedBy}</span> on {when(link.decidedAt)}{link.edited ? " (label edited)" : ""}.</p>}
      {link.status === "declared" && <p className="mt-3 text-ink-dim">Declared in <span className="font-mono">.twin/workspace.yml</span>. To change or remove it, edit that file.</p>}

      {link.status !== "declared" && (canEdit ? (
        <div className="mt-4 space-y-2">
          <label className="block text-ink-dim">Say it in your own words
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} className="mt-1 w-full rounded-md border border-line bg-void px-2 py-1.5 text-ink outline-none focus:border-accent" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void decide("confirmed")} data-testid="link-confirm" className="rounded-lg bg-nominal px-3 py-1.5 font-medium text-void disabled:opacity-50">Confirm</button>
            <button type="button" disabled={busy} onClick={() => void decide("rejected")} data-testid="link-reject" className="rounded-lg border border-line px-3 py-1.5 text-ink hover:bg-raised disabled:opacity-50">Reject</button>
            {(link.status === "confirmed" || link.status === "rejected") && <button type="button" disabled={busy} onClick={() => void decide("clear")} className="rounded-lg px-3 py-1.5 text-accent hover:underline disabled:opacity-50">Put back in the queue</button>}
          </div>
          {err && <p role="alert" className="text-failing">{err}</p>}
        </div>
      ) : <p className="mt-4 text-ink-faint">Only people with write access to the home repository can confirm or reject links.</p>)}
    </div>
  );
}
