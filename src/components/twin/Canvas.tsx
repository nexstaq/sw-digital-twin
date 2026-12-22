"use client";

import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, Controls, ReactFlow, ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { ChevronRight, Home, Search, Zap } from "lucide-react";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { childrenOf, nodeById } from "@/lib/graph/fixture";
import { laneLayout } from "@/lib/architecture/classify";
import { displayEdges, visibleNodes } from "@/lib/architecture/view";
import { FlowPicker } from "./FlowPicker";
import { NoFlows } from "./NoFlows";
import { blastRadius } from "@/lib/graph/blast";
import { parsePath, pathSearch } from "@/lib/graph/path";
import { displayName } from "@/lib/graph/display";
import { dimmedIds, tileSubtitle } from "@/lib/graph/lens";
import { ancestry } from "@/lib/graph/nav";
import { useTwin } from "@/lib/store";
import type { NodeChange } from "@/lib/live/changes";
import { filesFor, type FileChange } from "@/lib/live/files";
import { ChangedFiles } from "./ChangedFiles";
import { WorkMap } from "./WorkMap";
import type { AgentShare } from "@/lib/provenance/provenance";
import type { EdgeRisk } from "@/lib/security/edges";
import { EdgeRiskCard } from "./EdgeRiskCard";
import { AnimatedEdge, useReducedMotion, type FlowEdge } from "./AnimatedEdge";
import type { ReactNode } from "react";
import type { Incident } from "@/lib/health/incident";
import { propagateToAncestors, type OverlayMark } from "@/lib/security/overlay";
import { toDigest } from "@/lib/ask/digest";
import { CommandPalette } from "./CommandPalette";
import { GoNoGoBanner } from "./GoNoGoBanner";
import { HighlightBar } from "./HighlightBar";
import { ReplayBar } from "./ReplayBar";
import { LensSwitcher } from "./LensSwitcher";
import { SideDrawer } from "./SideDrawer";
import { VocabContext } from "./status";
import { TILE_H, TILE_W, TileNodeComponent, type TileNode } from "./NodeTile";
import { TimelineScrubber } from "./TimelineScrubber";
import { TourPlayer, useTourSteps } from "./TourPlayer";
import { SimulatePanel } from "./SimulatePanel";

const nodeTypes = { tile: TileNodeComponent };
const edgeTypes = { flow: AnimatedEdge };
/** The layout engine is ~1.7 MB, so it loads the first time a map is laid out, not with every page that links to one. */
let elkPromise: Promise<{ layout: (g: unknown) => Promise<{ children?: { id: string; x?: number; y?: number }[] }> }> | undefined;
const getElk = () => (elkPromise ??= import("elkjs/lib/elk.bundled.js").then((m) => new m.default() as never));
/** zooming in past this over a node with children opens it */
const AUTO_DRILL_ZOOM = 1.5;

interface ViewProps { /** "security" recolours the same map by risk: own headline, no lens switcher or deploy timeline */ mode?: "health" | "security"; /** replaces the GO / NO-GO banner */ banner?: ReactNode; incident?: Incident | null; anchor?: number; headerExtra?: ReactNode; /** drawer section for editing the selected node (people with push access) */ nodeEditor?: (node: TwinNode) => ReactNode; /** which blocks an agent touched recently, and how (Z4) */ activity?: Map<string, OverlayMark>; /** what changed at or below each block (L2) */ changes?: Map<string, NodeChange>; /** which agents built each block */ provenance?: Map<string, AgentShare[]>; /** every file an agent wrote to, so a block can say which */ files?: FileChange[]; /** fly to a block by id (opens every level above it) */ onJump?: (nodeId: string) => void; /** the replay clock, when replaying */ workNow?: number; /** how secure each connection is (L3); click a link for the why, and the Risk lens colours links by it */ edgeRisks?: Map<string, EdgeRisk> }

/** a drawn link may be one exact part of a stored edge: "e3~1" is part 1 of "e3" */
const baseId = (id: string) => id.split("~")[0];
const edgePart = (e: TwinGraph["edges"][number] | undefined, id: string) => (id.includes("~") ? e?.parts?.[Number(id.split("~")[1])] : undefined);

function Inner({ graph: realGraph, incident, anchor, headerExtra, nodeEditor, mode = "health", banner, activity, changes, provenance, files, onJump, workNow, edgeRisks }: { graph: TwinGraph } & ViewProps) {
  const { path, selectedId, lens, drill, upTo, select, setPath, setLens, tourStep, highlight, setHighlight, setPalette, replay, setReplay, setScrub } = useTwin();
  // In the Simulate lens the map shows the simulation's health; the banner, timeline and everything else keep using the real one.
  const simOverlay = useTwin((s) => s.simOverlay);
  const simulating = lens === "simulate" && mode === "health";
  const graph = simulating && simOverlay ? simOverlay : realGraph;
  const story = useTourSteps(graph);
  const touring = lens === "tour";
  const tourNodeId = touring ? story.tour[Math.min(tourStep, story.tour.length - 1)]?.nodeId : undefined;
  const rf = useReactFlow();
  const reduced = useReducedMotion();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const hydrating = useRef(true);
  const opening = useRef(false);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  // live health swaps `graph` for a new object every few seconds; structure-only effects read it through this ref
  const graphRef = useRef(graph);
  useEffect(() => { graphRef.current = graph; });
  const lensRef = useRef(lens);
  useEffect(() => { lensRef.current = lens; });

  // --- URL <-> zoom path (shareable views, browser back/forward) ---
  useEffect(() => {
    setPath(parsePath(window.location.search, graphRef.current));
    hydrating.current = true;
    const onPop = () => setPath(parsePath(window.location.search, graphRef.current));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [graph.repo, graph.nodes.length, setPath]);

  useEffect(() => {
    if (hydrating.current) { hydrating.current = false; return; } // first pass: URL is the source of truth
    const next = pathSearch(path, window.location.search);
    if (next !== window.location.search) {
      window.history.pushState(null, "", `${window.location.pathname}${next}`);
    }
  }, [path]);

  // zoom into a node, then swap the view to its children
  const open = useCallback((id: string) => {
    if (opening.current) return; // wheel/dblclick can fire several times mid-animation
    if (reduced) return drill(id);
    opening.current = true;
    rf.fitView({ nodes: [{ id }], padding: 1.6, maxZoom: 1.7, duration: 320 });
    setTimeout(() => { drill(id); opening.current = false; }, 300);
  }, [rf, drill, reduced]);

  // entering the tour starts from the top level; each step flies to its node
  useEffect(() => { if (touring && useTwin.getState().path.length) upTo(0); }, [touring, upTo]);

  // Esc: deselect, then go up a level
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const { selectedId: sel, path: pth, highlight: hl } = useTwin.getState();
      if (useTwin.getState().replay) { setReplay(null); setHighlight(null); setScrub(0); }
      else if (hl) setHighlight(null);
      else if (sel) select(null);
      else if (pth.length) upTo(pth.length - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select, upTo, setHighlight, setReplay, setScrub]);
  // a ⌘K answer takes the canvas to where the answer lives
  useEffect(() => {
    if (!highlight) return;
    setPath(highlight.path);
    if (highlight.mode === "info" && highlight.focusId) useTwin.getState().select(highlight.focusId);
  }, [highlight, setPath]);
  // everything that should stay bright: the answer and the blocks that contain it
  const lit = useMemo(() => {
    if (!highlight) return null;
    const ids = new Set<string>();
    for (const id of [...highlight.ids, ...(highlight.focusId ? [highlight.focusId] : [])]) { ids.add(id); for (const a of ancestry(graph, id)) ids.add(a); }
    return ids;
  }, [highlight, graph]);

  const parentId = path.at(-1) ?? null;
  const visible = useMemo(
    () => visibleNodes(graph, parentId, lens === "architecture").sort((a, b) => (a.narrative?.order ?? 99) - (b.narrative?.order ?? 99)),
    [graph, parentId, lens],
  );
  const [laid, setLaid] = useState<{ nodes: TileNode[]; edges: FlowEdge[] }>({ nodes: [], edges: [] });
  const layoutKey = useMemo(() => {
    const ids = new Set(visible.map((v) => v.id));
    void ids;
    return `${lens === "architecture" ? "A" : "-"}${visible.map((v) => v.id).join("|")}#${displayEdges(graph, visible, lens === "architecture").map((x) => x.id).join("|")}`;
  }, [visible, graph, lens]);

  useEffect(() => {
    let cancelled = false;
    const graph = graphRef.current;
    const archLens = lensRef.current === "architecture";
    const visible = visibleNodes(graph, parentId, archLens).sort((a, b) => (a.narrative?.order ?? 99) - (b.narrative?.order ?? 99));
    const es = displayEdges(graph, visible, archLens).map((x) => ({ id: x.id, from: x.from, to: x.to, throughput: x.throughput, errorRate: x.errorRate }));
    const arch = archLens && visible.some((v) => v.layer);
    const lanes = arch ? laneLayout(visible, { w: TILE_W, h: TILE_H }) : null;
    (lanes ? Promise.resolve(null) : getElk())
      .then((elk) => elk && elk.layout({
        id: "root",
        layoutOptions: {
          "elk.algorithm": "layered",
          "elk.direction": "RIGHT",
          "elk.spacing.nodeNode": "44",
          "elk.layered.spacing.nodeNodeBetweenLayers": "64",
          "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
          "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES", // honours the flow order hint
        },
        children: visible.map((v) => ({ id: v.id, width: TILE_W, height: TILE_H })),
        edges: es.map((x) => ({ id: x.id, sources: [x.from], targets: [x.to] })),
      }))
      .then((res) => {
        if (cancelled) return;
        setLaid({
          nodes: visible.map((v) => {
            const p = lanes ? lanes.pos.get(v.id) : res?.children?.find((c) => c.id === v.id);
            return {
              id: v.id, type: "tile", position: { x: p?.x ?? 0, y: p?.y ?? 0 },
              // known size => xyflow never hides the node while re-measuring after a data change
              width: TILE_W, height: TILE_H,
              data: { node: v, childCount: childrenOf(graph, v.id).length, dim: false, impacted: false, title: v.label },
            };
          }),
          edges: es.map((x) => ({
            id: x.id, source: x.from, target: x.to, type: "flow",
            data: { throughput: x.throughput, errorRate: x.errorRate },
          })),
        });
        // the lanes start at the left edge, where the status panel sits: leave room for it
        requestAnimationFrame(() => rf.fitView({ padding: archLens ? { top: 0.12, right: 0.12, bottom: 0.12, left: "340px" } : 0.12, minZoom: 0.6, duration: reduced ? 0 : 500 }));
      });
    return () => { cancelled = true; };
  }, [layoutKey, parentId, rf, reduced]);

  useEffect(() => {
    if (!touring || !tourNodeId || !laid.nodes.some((n) => n.id === tourNodeId)) return;
    rf.fitView({ nodes: [{ id: tourNodeId }], padding: 1.6, maxZoom: 1.25, duration: reduced ? 0 : 800 });
  }, [touring, tourNodeId, laid.nodes, rf, reduced]);

  // L2 "jump to": once the target's level is laid out, centre the camera on it (after the level's own fit-to-view, which would otherwise win)
  const focusId = useTwin((s) => s.focusId);
  useEffect(() => {
    if (!focusId || !laid.nodes.some((n) => n.id === focusId)) return;
    let cancelled = false;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (cancelled) return;
      rf.fitView({ nodes: [{ id: focusId }], padding: 1.6, maxZoom: 1.2, duration: reduced ? 0 : 600 });
      useTwin.getState().setFocus(null);
    }));
    return () => { cancelled = true; };
  }, [focusId, laid.nodes, rf, reduced]);

  useEffect(() => {
    if (!lit) return;
    const hit = laid.nodes.filter((n) => lit.has(n.id));
    if (hit.length) rf.fitView({ nodes: hit, padding: 0.5, maxZoom: 1.2, duration: reduced ? 0 : 600 });
  }, [lit, laid.nodes, rf, reduced]);

  // hovering a node shows what breaks if it fails
  const impact = useMemo(
    () => (hoverId ? blastRadius(laid.edges.map((e) => ({ id: e.id, from: e.source, to: e.target, kind: graph.edges.find((g) => g.id === baseId(e.id))?.kind ?? "calls", throughput: 0, errorRate: 0 })), hoverId) : null),
    [hoverId, laid.edges, graph.edges],
  );

  // lens: Ops spotlights anything that needs attention
  const lensDim = useMemo(() => dimmedIds(laid.nodes.map((n) => nodeById(graph, n.id) ?? n.data.node), lens), [laid.nodes, graph, lens]);
  // a touched block's glow is also visible from any ancestor that is open right now, the same way "impact" already climbs ancestry
  const visibleActivity = useMemo(() => (activity?.size ? propagateToAncestors(activity, (id) => ancestry(graph, id)) : activity), [activity, graph]);
  // a chosen flow lights its steps and the links between them, numbered, in the Architecture lens
  const [flowId, setFlowId] = useState<string | null>(null);
  const flow = lens === "architecture" ? graph.flows?.find((f) => f.id === flowId) ?? null : null;
  const flowSteps = useMemo(() => {
    const m = new Map<string, number>();
    const shown = new Set(visible.map((v) => v.id));
    // a step inside a block that is not opened (a route inside its service) is numbered on the block that shows it
    flow?.steps.forEach((st, i) => {
      const at = [st.nodeId, ...ancestry(graph, st.nodeId).reverse()].find((id) => shown.has(id));
      if (at && !m.has(at)) m.set(at, i + 1);
    });
    return m;
  }, [flow, graph, visible]);
  const flowEdges = useMemo(() => {
    if (!flow) return null;
    const shown = new Set(visible.map((v) => v.id));
    const at = (id: string) => [id, ...ancestry(graph, id).reverse()].find((x) => shown.has(x)) ?? id;
    const pairs = new Set(flow.steps.slice(1).flatMap((st, i) => [`${at(flow.steps[i].nodeId)}>${at(st.nodeId)}`, `${at(st.nodeId)}>${at(flow.steps[i].nodeId)}`]));
    return new Set(displayEdges(graph, visible, true).filter((d) => pairs.has(`${d.from}>${d.to}`)).map((d) => d.id));
  }, [flow, graph, visible]);
  const nodes = useMemo(
    () => laid.nodes.map((nd0) => {
      const fresh = nodeById(graph, nd0.id) ?? nd0.data.node;
      const nd = { ...nd0, data: { ...nd0.data, node: fresh, childCount: childrenOf(graph, nd0.id).length } };
      const inBlast = impact ? nd.id === hoverId || impact.nodes.has(nd.id) : true;
      return {
        ...nd, selected: nd.id === selectedId || nd.id === highlight?.focusId,
        data: {
          ...nd.data,
          title: displayName(nd.data.node, lens),
          subtitle: tileSubtitle(nd.data.node, lens),
          step: flowSteps.get(nd.id),
          dim: flow ? !flowSteps.has(nd.id) : touring ? nd.id !== tourNodeId : lit ? !lit.has(nd.id) : impact ? !inBlast : lensDim.has(nd.id),
          impacted: highlight?.mode === "impact" ? highlight.ids.includes(nd.id) : !!impact && impact.nodes.has(nd.id),
          activity: visibleActivity?.get(nd.id),
          change: changes?.get(nd.id),
          agents: provenance?.get(nd.id),
        },
      };
    }),
    [laid.nodes, graph, selectedId, lens, lensDim, lit, highlight, impact, hoverId, touring, tourNodeId, visibleActivity, changes, provenance, flow, flowSteps],
  );
  const edges = useMemo(
    () => laid.edges.map((e) => {
      const fresh = graph.edges.find((g) => g.id === baseId(e.id));
      return { ...e, data: { ...e.data!, throughput: fresh?.throughput ?? e.data!.throughput, errorRate: fresh?.errorRate ?? e.data!.errorRate, provisional: fresh?.provisional, risk: lens === "risk" ? edgeRisks?.get(baseId(e.id))?.level : undefined, label: lens === "architecture" ? edgePart(graph.edges.find((g) => g.id === baseId(e.id)), e.id)?.label ?? fresh?.label : undefined, faded: (flowEdges ? !flowEdges.has(e.id) : false) || (!!impact && !impact.edges.has(e.id)) || (simulating && !!highlight?.edgeIds && !highlight.edgeIds.includes(e.id)) } };
    }),
    [laid.edges, graph.edges, impact, simulating, highlight, lens, edgeRisks, flowEdges],
  );
  const [edgeSel, setEdgeSel] = useState<string | null>(null);
  const selEdgeRisk = edgeSel ? edgeRisks?.get(baseId(edgeSel)) : undefined;
  const hovered = hoverId ? nodeById(graph, hoverId) : null;

  const selected = selectedId ? nodeById(graph, selectedId) ?? null : null;
  const crumbs = path.map((id) => nodeById(graph, id)!);

  return (
    <div className="flex h-dvh flex-col">
      <header className="relative z-30 flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line bg-surface/80 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <div className="grid h-7 w-7 place-items-center rounded-lg bg-accent/15 text-accent">◎</div>
          <div className="leading-tight">
            <div className="text-sm font-semibold">Mission Control</div>
            <div className="font-mono text-[11px] text-ink-dim">{graph.repo}</div>
          </div>
        </div>
        {mode === "security" ? banner : <GoNoGoBanner graph={realGraph} onShow={(b) => { setHighlight(null); setPath(b.path); select(b.id); }} />}
        <div className="ml-auto flex items-center gap-2">
          {headerExtra}
          <button onClick={() => setPalette(true)} aria-label="Ask or jump (Command K)" className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[13px] text-ink-dim hover:text-ink">
            <Search size={14} aria-hidden /><span className="hidden lg:inline">Ask or jump</span><kbd className="hidden rounded border border-line px-1 font-mono text-[10px] text-ink-faint lg:inline">⌘K</kbd>
          </button>
          {mode === "health" && <LensSwitcher />}
        </div>
      </header>

      <nav aria-label="Mission path" className="flex items-center gap-1 px-4 py-2 text-[13px] text-ink-dim">
        <button onClick={() => upTo(0)} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-raised hover:text-ink">
          <Home size={13} /> System
        </button>
        {crumbs.map((c, i) => (
          <span key={c.id} className="flex items-center gap-1">
            <ChevronRight size={13} className="text-ink-faint" />
            <button onClick={() => upTo(i + 1)} className="rounded px-1.5 py-0.5 hover:bg-raised hover:text-ink">{c.label}</button>
          </span>
        ))}
      </nav>

      <div ref={wrapRef} className={`relative flex-1 ${simulating ? "max-md:pb-[46dvh] md:pr-[27.5rem]" : ""}`} onPointerMove={(e) => { pointer.current = { x: e.clientX, y: e.clientY }; }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          colorMode="dark"
          minZoom={0.3}
          maxZoom={1.8}
          zoomOnDoubleClick={false}
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={(_, nd) => { select(nd.id); }}
          onNodeDoubleClick={(_, nd) => childrenOf(graph, nd.id).length && open(nd.id)}
          onNodeMouseEnter={(_, nd) => setHoverId(nd.id)}
          onNodeMouseLeave={() => setHoverId(null)}
          onMoveEnd={(event, vp) => {
            // user-initiated zoom only (programmatic fitView passes no event)
            if (!event || vp.zoom < AUTO_DRILL_ZOOM || !wrapRef.current) return;
            // wheel-zoom is anchored on the cursor, so that is the node the user is diving into
            const r = wrapRef.current.getBoundingClientRect();
            const at = pointer.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            const c = rf.screenToFlowPosition(at);
            const hit = laid.nodes.find((n) =>
              c.x >= n.position.x && c.x <= n.position.x + TILE_W && c.y >= n.position.y && c.y <= n.position.y + TILE_H);
            if (hit && hit.data.childCount > 0) open(hit.id);
          }}
          onPaneClick={() => { select(null); setEdgeSel(null); }}
          onEdgeClick={(_, e) => { select(null); setEdgeSel(e.id); }}
          proOptions={{ hideAttribution: false }}
        >
          <Background variant={BackgroundVariant.Dots} gap={28} size={1.2} color="#1a2638" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
        <SideDrawer
          node={touring || simulating ? null : selected}
          lens={lens}
          childCount={selected ? childrenOf(graph, selected.id).length : 0}
          changedFiles={selected && files?.length ? (() => { const f = filesFor(files, graph, selected.id); return f.self.length + f.inside.length ? <ChangedFiles self={f.self} inside={f.inside} graph={graph} onJump={onJump} /> : null; })() : undefined}
          editor={selected && nodeEditor ? nodeEditor(selected) : undefined}
          onClose={() => select(null)}
          onDrill={() => selected && open(selected.id)}
          onAsk={async (nodeId, question) => {
            const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "explain", nodeId, question, digest: toDigest(graph) }) });
            return (await res.json()) as { ok: true; text: string } | { ok: false; message: string };
          }}
        />
        {lens === "architecture" && graph.flows?.length ? <FlowPicker graph={graph} flows={graph.flows} activeId={flowId} onPick={(f) => setFlowId(f?.id ?? null)} /> : null}
        {lens === "architecture" && !graph.flows?.length && graph.nodes.length > 0 ? <NoFlows graph={graph} /> : null}
        {files?.length && onJump && !selected && !touring && !simulating && !edgeSel ? <WorkMap files={files} graph={graph} onJump={onJump} now={workNow} /> : null}
        {files?.length && path.length > 0 && !touring && !simulating && !selected ? (() => {
          const f = filesFor(files, graph, path[path.length - 1]!);
          return f.self.length + f.inside.length ? (
            <div className="pointer-events-auto absolute bottom-12 right-4 z-10 max-h-72 w-80 overflow-y-auto rounded-xl border border-line bg-surface/95 p-3 text-xs backdrop-blur">
              <ChangedFiles compact self={f.self} inside={f.inside} graph={graph} onJump={onJump} />
            </div>
          ) : null;
        })() : null}
        {selEdgeRisk && edgeSel && !touring && !simulating && <EdgeRiskCard risk={selEdgeRisk} graph={graph} edgeId={edgeSel} onClose={() => setEdgeSel(null)} />}
        {touring && <TourPlayer graph={graph} onExit={() => setLens("overview")} />}
        {simulating && <SimulatePanel graph={realGraph} />}
        {replay && incident && anchor ? <ReplayBar graph={graph} incident={incident} anchor={anchor} /> : !simulating && <HighlightBar graph={graph} />}
        <p className={`pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 text-xs text-ink-faint ${touring || highlight || replay || simulating ? "hidden" : ""}`}>
          {hovered && impact ? (
            <span className="flex items-center gap-1.5 rounded-full border border-failing/40 bg-surface/90 px-3 py-1 text-ink-dim">
              <Zap size={12} className="text-failing" aria-hidden />
              If {hovered.label} fails:{" "}
              <span className="text-ink">
                {impact.nodes.size ? [...impact.nodes].map((id) => nodeById(graph, id)?.label).join(", ") : "nothing else is affected"}
              </span>
            </span>
          ) : (
            "Click for details · double-click or zoom in to open · Esc to go back"
          )}
        </p>
      </div>

      {mode === "health" && <TimelineScrubber deploys={graph.deploys} activity={graph.activity} incident={incident} anchor={anchor} />}
      <CommandPalette graph={graph} />
    </div>
  );
}

export function Canvas({ graph, ...view }: { graph: TwinGraph } & ViewProps) {
  return (
    <VocabContext.Provider value={view.mode === "security" ? "security" : "health"}>
      <ReactFlowProvider>
        <Inner graph={graph} {...view} />
      </ReactFlowProvider>
    </VocabContext.Provider>
  );
}
