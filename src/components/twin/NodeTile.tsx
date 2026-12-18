"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  Bot, Boxes, Cloud, Database, FileCode2, Globe, Layers, ListOrdered, Package, Play, ChevronRight, type LucideIcon,
} from "lucide-react";
import type { NodeKind, TwinNode } from "@/lib/graph/types";
import type { NodeChange } from "@/lib/live/changes";
import type { AgentShare } from "@/lib/provenance/provenance";
import { AgentChips } from "../provenance/AgentChips";
import type { OverlayMark } from "@/lib/security/overlay";
import { Sparkline, StatusRing, STATUS, useStatusLabel } from "./status";

const VERDICT_COLOR: Record<OverlayMark["verdict"], string> = { clean: "var(--color-nominal)", review: "var(--color-degraded)", "at-risk": "var(--color-failing)", working: "var(--color-accent)" };
const VERDICT_LABEL: Record<OverlayMark["verdict"], string> = { clean: "clean", review: "under review", "at-risk": "at risk", working: "being edited now" };

/**
 * An agent just touched this block (Z4): a distinct badge, separate from the health-state glow, coloured by the
 * current security verdict and fading as `age` approaches 1. The CSS pulse already turns itself off under
 * prefers-reduced-motion (globals.css); what is left — a static ring at full opacity — still carries the same
 * information without the animation, never just a dimmer glow.
 */
const short = (t: string, n = 24) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/**
 * L2: the change vocabulary, one set of colours everywhere (and none of them a health colour): violet = new (not
 * committed), blue = edited. A block says what is NEW inside it by name when there is one thing, by count otherwise.
 */
function ChangeChips({ node, change }: { node: TwinNode; change?: NodeChange }) {
  const chips: { key: string; tone: "added" | "edited"; text: string; title: string }[] = [];
  if (node.provisional) chips.push({ key: "new", tone: "added", text: "new · not committed", title: "In your working tree only. Not committed or scanned yet." });
  else if (change) {
    if (change.added.length) chips.push({ key: "add", tone: "added", text: change.added.length === 1 ? `+ ${short(change.added[0])}` : `+${change.added.length} new inside`, title: `New, not committed, inside this block: ${change.added.join(", ")}. Open it, or use the change list, to jump there.` });
    if (change.selfFiles) chips.push({ key: "self", tone: "edited", text: `edited ${change.selfFiles} file${change.selfFiles === 1 ? "" : "s"}${change.where ? ` · ${change.where}` : ""}`, title: `An agent wrote to this block recently${change.where ? `, in ${change.where}` : ""}. Select the block to see the files.` });
    else if (change.edited) chips.push({ key: "ed", tone: "edited", text: `~${change.edited} edited inside`, title: "An agent wrote to blocks inside this one recently." });
    if (!change.added.length && change.links) chips.push({ key: "ln", tone: "added", text: `+${change.links} link${change.links === 1 ? "" : "s"}`, title: "New, uncommitted links inside this block." });
  }
  if (!chips.length) return null;
  return (
    <div className="pointer-events-none absolute -top-2.5 left-1.5 right-1.5 flex flex-wrap gap-1">
      {chips.map((c) => (
        <span key={c.key} title={c.title} className="max-w-full truncate rounded-full px-1.5 py-px text-[9.5px] font-semibold tracking-wide text-void" style={{ backgroundColor: c.tone === "added" ? "var(--color-added)" : "var(--color-accent)" }}>{c.text}</span>
      ))}
    </div>
  );
}

function ActivityBadge({ mark }: { mark: OverlayMark }) {
  const color = VERDICT_COLOR[mark.verdict];
  return (
    <span
      className="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full"
      style={{ backgroundColor: color, opacity: 1 - mark.age * 0.85, color: "var(--color-void)" }}
      role="img"
      aria-label={`Recently touched by an agent: ${VERDICT_LABEL[mark.verdict]}`}
    >
      <span className="pulse-ring absolute inset-0 rounded-full border" style={{ borderColor: color }} />
      <Bot size={11} strokeWidth={2.4} />
    </span>
  );
}

const KIND_ICON: Record<NodeKind, LucideIcon> = {
  service: Boxes, job: Play, package: Package, datastore: Database, queue: ListOrdered,
  external: Cloud, endpoint: Globe, file: FileCode2, env: Layers,
};

export const TILE_W = 236;
export const TILE_H = 104;

interface ViewProps {
  node: TwinNode;
  childCount?: number;
  selected?: boolean;
  dim?: boolean;
  /** impacted by the hovered node failing */
  impacted?: boolean;
  /** name to show (friendly or technical depending on lens) */
  title?: string;
  /** line under the name, chosen by lens; defaults to the node kind */
  subtitle?: string;
  /** an agent touched this block recently (Z4) */
  activity?: OverlayMark;
  /** what changed at or below this block (L2) */
  change?: NodeChange;
  /** which agents wrote to this block (or inside it) */
  agents?: AgentShare[];
  /** position in the flow being shown (1, 2, 3 …) */
  step?: number;
}

/** Pure presentational tile, usable outside React Flow. */
export function NodeTileView({ node, childCount = 0, selected, dim, impacted, title, subtitle, activity, change, agents, step }: ViewProps) {
  const s = STATUS[node.state];
  const statusLabel = useStatusLabel();
  const Icon = KIND_ICON[node.kind];
  return (
    <div
      className={`relative rounded-xl border bg-surface/95 px-3.5 py-3 backdrop-blur transition-[opacity,box-shadow,transform] duration-300 ${node.provisional ? "border-dashed border-added/80 change-in" : impacted ? "border-failing/80" : s.border} ${selected ? "scale-[1.03]" : ""} ${activity && activity.age < 0.2 ? "change-flash" : ""}`}
      style={{
        width: TILE_W,
        height: TILE_H,
        opacity: dim ? 0.42 : 1,
        boxShadow: impacted ? "0 0 0 2px var(--color-failing), 0 0 28px -4px var(--color-failing)" : node.state === "nominal" || node.state === "unknown"
          ? selected ? `0 0 0 1.5px ${s.color}` : "none"
          : `0 0 ${selected ? 34 : 22}px -6px ${s.color}, 0 0 0 ${selected ? 1.5 : 0}px ${s.color}`,
      }}
    >
      {step ? <span data-testid="flow-step" className="absolute -left-2.5 -top-2.5 z-10 grid h-6 w-6 place-items-center rounded-full bg-accent font-mono text-[12px] font-bold text-void shadow-lg">{step}</span> : null}
      {activity && <ActivityBadge mark={activity} />}
      <ChangeChips node={node} change={change} />
      {agents && agents.length > 0 && <div className="mt-1.5"><AgentChips agents={agents} /></div>}
      <div className="flex items-start gap-2.5">
        <StatusRing status={node.state} label={statusLabel(node.state)} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-semibold leading-tight text-ink">{title ?? node.label}</div>
          {subtitle ? (
            <div title={subtitle} className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-dim">{subtitle}</div>
          ) : (
            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-dim">
              <Icon size={11} aria-hidden />
              <span className="capitalize">{node.kind}</span>
            </div>
          )}
        </div>
      </div>
      <div className="absolute inset-x-3.5 bottom-2.5 flex items-end justify-between">
        <Sparkline values={node.spark} status={node.state} />
        {childCount > 0 ? (
          <span className="flex items-center gap-0.5 rounded-full bg-raised px-1.5 py-0.5 text-[10.5px] text-ink-dim">
            {childCount} <ChevronRight size={11} aria-hidden />
          </span>
        ) : (
          <span className="font-mono text-[11px] tabular-nums text-ink-faint">{Math.round(node.score * 100)}</span>
        )}
      </div>
    </div>
  );
}

export type TileNode = Node<{ node: TwinNode; childCount: number; dim: boolean; impacted: boolean; title: string; subtitle?: string; activity?: OverlayMark; change?: NodeChange; agents?: AgentShare[]; step?: number }, "tile">;

export function TileNodeComponent({ data, selected }: NodeProps<TileNode>) {
  return (
    <div className="tile-in">
      <Handle type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-line" />
      <NodeTileView node={data.node} childCount={data.childCount} dim={data.dim} impacted={data.impacted} title={data.title} subtitle={data.subtitle} activity={data.activity} change={data.change} agents={data.agents} step={data.step} selected={selected} />
      <Handle type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-line" />
    </div>
  );
}
