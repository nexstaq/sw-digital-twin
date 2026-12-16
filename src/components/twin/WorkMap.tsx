"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, FolderGit2 } from "lucide-react";
import type { TwinGraph } from "@/lib/graph/types";
import type { FileChange } from "@/lib/live/files";
import { workAreas, type WorkArea } from "@/lib/live/narrate";
import { agentColor } from "@/lib/provenance/provenance";
import { ChangedFiles } from "./ChangedFiles";

const FLASH_MS = 4_000;

/**
 * "Where the work is": the folders agents are changing, busiest and most recent first, drawn on the map itself. The map's blocks are
 * coarse (all of src/ is one block), so this is the layer that shows WHERE inside a block the work is. Each tile: the folder, how
 * many files and edits, who (one dot per agent, in their colour), a bar for how much, and a glow while it is being written to.
 * Click a tile for its files. `now` is the replay clock when replaying.
 */
export function WorkMap({ files, graph, onJump, now: replayNow }: { files: FileChange[]; graph: TwinGraph; onJump: (nodeId: string) => void; now?: number }) {
  const [open, setOpen] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (replayNow !== undefined) return;
    setClock(Date.now()); // eslint-disable-line react-hooks/set-state-in-effect
    const t = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(t);
  }, [replayNow]);
  const now = replayNow ?? clock;

  const areas = workAreas(files).slice(0, 10);
  if (areas.length === 0) return null;
  const max = Math.max(...areas.map((a) => a.writes));
  const totalFiles = files.length, totalEdits = files.reduce((s, f) => s + f.writes, 0);
  const sel = areas.find((a) => a.folder === picked) ?? null;

  return (
    <section aria-label="Where the work is" className="pointer-events-auto absolute right-4 top-4 z-10 max-h-[calc(100%-2rem)] w-80 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface/95 p-3 text-xs backdrop-blur">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 text-left text-ink">
        <FolderGit2 size={13} className="shrink-0 text-accent" aria-hidden />
        <span className="min-w-0 flex-1"><span className="font-medium">Where the work is</span> <span className="text-ink-faint">· {areas.length} folder{areas.length === 1 ? "" : "s"}, {totalFiles} file{totalFiles === 1 ? "" : "s"}, {totalEdits} edit{totalEdits === 1 ? "" : "s"}</span></span>
        {open ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
      </button>
      {open && (
        <>
          <p className="mt-1 text-[10.5px] text-ink-faint">Folders agents are changing. Brighter bar = more edits; a glow means it is being written to right now.</p>
          <ul className="mt-2 grid grid-cols-2 gap-1.5">
            {areas.map((a) => <Tile key={a.folder} area={a} max={max} now={now} selected={picked === a.folder} onPick={() => setPicked(picked === a.folder ? null : a.folder)} />)}
          </ul>
          {sel && (
            <div className="mt-2 rounded-lg border border-line bg-raised/60 p-2">
              <div className="mb-1 truncate font-mono text-ink" title={sel.folder}>{sel.folder}</div>
              <ChangedFiles compact self={sel.files} inside={[]} graph={graph} onJump={onJump} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Tile({ area, max, now, selected, onPick }: { area: WorkArea; max: number; now: number; selected: boolean; onPick: () => void }) {
  const parts = area.folder.split("/");
  const name = parts[parts.length - 1]!, parent = parts.slice(0, -1).join("/");
  const live = now > 0 && now - area.lastTs >= 0 && now - area.lastTs < FLASH_MS;
  const heat = Math.max(0.15, area.writes / max);
  return (
    <li>
      <button type="button" onClick={onPick} aria-pressed={selected} title={`${area.folder}: ${area.files.length} file${area.files.length === 1 ? "" : "s"}, ${area.writes} edit${area.writes === 1 ? "" : "s"}${area.created ? `, ${area.created} new` : ""}`}
        className={`relative w-full overflow-hidden rounded-lg border bg-raised px-2 py-1.5 text-left hover:border-accent/60 ${selected ? "border-accent" : live ? "border-accent/70 change-flash" : "border-line"}`}>
        {parent && <span className="block truncate text-[9.5px] text-ink-faint">{parent}/</span>}
        <span className="block truncate font-mono text-[12px] font-semibold text-ink">{name}</span>
        <span className="mt-0.5 flex items-center gap-1 text-[10px] text-ink-dim">
          {area.files.length} file{area.files.length === 1 ? "" : "s"} · {area.writes} edit{area.writes === 1 ? "" : "s"}
          {area.created > 0 && <span className="rounded-full px-1 text-[9px] font-semibold text-void" style={{ backgroundColor: "var(--color-added)" }}>{area.created} new</span>}
        </span>
        <span className="mt-1 flex items-center gap-1">
          {area.agents.slice(0, 4).map((g) => <span key={g.agent} title={`${g.agent}: ${g.writes}`} className="h-2 w-2 rounded-full" style={{ backgroundColor: agentColor(g.agent) }} />)}
          {area.agents.length > 4 && <span className="text-[9px] text-ink-faint">+{area.agents.length - 4}</span>}
        </span>
        <span className="absolute inset-x-0 bottom-0 h-[3px]" style={{ backgroundColor: "var(--color-accent)", opacity: heat, transform: `scaleX(${heat})`, transformOrigin: "left" }} aria-hidden />
      </button>
    </li>
  );
}
