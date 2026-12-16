import type { TwinGraph } from "@/lib/graph/types";
import { changeFeed } from "@/lib/live/changes";
import type { LiveEvent } from "@/lib/live/events";
import type { EdgeLevel, EdgeRisk } from "@/lib/security/edges";

/**
 * Session impact: what one build session did to the map, in plain terms. Pure: the session's events, the map it ran against
 * and (optionally) the per-link ratings in, a summary out. It reuses the change feed, so a replay, the live view and this
 * report can never disagree about what changed.
 */
export interface ImpactBlock { nodeId: string; label: string; files: number; isNew: boolean }
export interface ImpactLink { edgeId: string; label: string; nodeId: string; level: EdgeLevel; score: number }
export interface SessionImpact {
  durationMs: number;
  agents: string[];
  filesWritten: number;
  blocks: ImpactBlock[];
  links: ImpactLink[];
  /** the single worst new link, or null when none could be rated worse than "unknown" */
  worst: ImpactLink | null;
  headline: string;
}

const isWrite = (e: LiveEvent) => e.kind === "tool" && (e.op === "write" || e.op === "edit") && !!e.path;
const RANK: Record<EdgeLevel, number> = { high: 3, medium: 2, low: 1, unknown: 0 };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function sessionImpact(events: readonly LiveEvent[], graph: TwinGraph, risks?: ReadonlyMap<string, EdgeRisk>): SessionImpact {
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const start = sorted[0]?.ts ?? 0;
  const end = sorted[sorted.length - 1]?.ts ?? 0;
  const feed = changeFeed(sorted, graph, Number.MAX_SAFE_INTEGER, end);
  const writes = sorted.filter(isWrite);

  const blocks: ImpactBlock[] = feed
    .filter((c) => c.kind !== "linked")
    .map((c) => ({ nodeId: c.nodeId, label: c.label, files: c.files ?? 0, isNew: c.kind === "added" }))
    .sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.files - a.files || a.label.localeCompare(b.label));

  const links: ImpactLink[] = feed
    .filter((c) => c.kind === "linked" && c.edgeId)
    .map((c) => {
      const r = risks?.get(c.edgeId!);
      return { edgeId: c.edgeId!, label: c.label, nodeId: c.nodeId, level: r?.level ?? "unknown", score: r?.score ?? 0 };
    })
    .sort((a, b) => RANK[b.level] - RANK[a.level] || b.score - a.score);

  const worst = links.find((l) => l.level !== "unknown") ?? null;
  const newBlocks = blocks.filter((b) => b.isNew).length;
  const parts: string[] = [];
  if (blocks.length) parts.push(`touched ${plural(blocks.length, "block")}${newBlocks ? `, ${newBlocks} new` : ""}`);
  if (links.length) parts.push(`added ${plural(links.length, "connection")}${worst ? ` (worst: ${worst.level} risk)` : " (not rated yet)"}`);
  const headline = writes.length === 0 ? "No files were written in this session." : `${plural(writes.length, "write")} in ${plural(new Set(writes.map((w) => w.path)).size, "file")}: ${parts.join("; ") || "nothing that maps to a block"}.`;

  return {
    durationMs: end - start,
    agents: [...new Set(sorted.map((e) => e.agent ?? "main"))],
    filesWritten: new Set(writes.map((w) => w.path)).size,
    blocks, links, worst, headline,
  };
}

const LEVEL_WORD: Record<EdgeLevel, string> = { high: "high risk", medium: "medium risk", low: "low risk", unknown: "not rated yet" };

/** The report as Markdown, for pasting into a pull request. Only block and link names and counts: no paths, no code. */
export function impactMarkdown(i: SessionImpact): string {
  const lines = ["### Build session impact", "", i.headline];
  if (i.blocks.length) lines.push("", "**Blocks**", ...i.blocks.map((b) => `- ${b.isNew ? "new: " : ""}${b.label}${b.files ? ` (${plural(b.files, "file")})` : ""}`));
  if (i.links.length) lines.push("", "**New connections**", ...i.links.map((l) => `- ${l.label}: ${LEVEL_WORD[l.level]}${l.score ? ` (${l.score}/100)` : ""}`));
  lines.push("", `Agents: ${i.agents.join(", ")}`);
  return lines.join("\n");
}
