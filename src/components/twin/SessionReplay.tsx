"use client";

import { useEffect, useRef, useState } from "react";
import { History, Pause, Play, X } from "lucide-react";
import type { Recording, RecordingMeta } from "@/lib/live/recording";
import type { Replay } from "./useLiveAgents";

const SPEEDS = [1, 5, 20, 60];
const fmt = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/**
 * Phase 4: replay a recorded build session on the same map. Picking one pauses the live feed; the scrubber sets the clock the
 * live derivations read, so the roster, working tags, new blocks and the change feed all run exactly as they did then.
 */
export function SessionReplay({ repo, replay, onReplay }: { repo: string; replay: Replay | null; onReplay: (r: Replay | null) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<RecordingMeta[] | null>(null);
  const [rec, setRec] = useState<Recording | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(20);
  const [error, setError] = useState("");
  const tRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch(`/api/live/recordings?repo=${encodeURIComponent(repo)}`).then(async (r) => {
      if (!alive) return;
      if (r.ok) setList(((await r.json()) as { recordings: RecordingMeta[] }).recordings); else setError("Could not load recordings.");
    }).catch(() => alive && setError("Could not load recordings."));
    return () => { alive = false; };
  }, [open, repo]);

  useEffect(() => {
    if (!playing || !rec) return;
    const step = 200;
    const t = setInterval(() => {
      const next = Math.min(rec.endedAt, tRef.current + step * speed);
      tRef.current = next;
      onReplay({ events: rec.events, t: next });
      if (next >= rec.endedAt) setPlaying(false);
    }, step);
    return () => clearInterval(t);
  }, [playing, rec, speed, onReplay]);

  const pick = async (id: string) => {
    setError("");
    const r = await fetch(`/api/live/recordings?repo=${encodeURIComponent(repo)}&id=${encodeURIComponent(id)}`);
    if (!r.ok) return setError("Could not load that recording.");
    const { recording } = (await r.json()) as { recording: Recording };
    setRec(recording); tRef.current = recording.startedAt;
    onReplay({ events: recording.events, t: recording.startedAt }); setPlaying(true);
  };
  const exit = () => { setPlaying(false); setRec(null); onReplay(null); };

  return (
    <div className="pointer-events-auto mt-2 border-t border-line pt-2">
      <button onClick={() => (rec ? exit() : setOpen((o) => !o))} aria-expanded={open} className="flex items-center gap-1.5 text-ink-dim hover:text-ink">
        {rec ? <X size={12} aria-hidden /> : <History size={12} aria-hidden />} {rec ? "Back to live" : "Replay a session"}
      </button>
      {error && <div role="alert" className="mt-1 text-failing">{error}</div>}
      {open && !rec && (
        list === null ? <div className="mt-1 text-ink-faint">Loading…</div>
        : list.length === 0 ? <div className="mt-1 text-ink-faint">No recorded sessions yet. Every session the hook reports is recorded from now on.</div>
        : <ul className="mt-1.5 space-y-1">
            {list.map((m) => (
              <li key={m.id}>
                <button onClick={() => void pick(m.id)} className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-raised">
                  <span className="shrink-0 font-medium text-ink">{new Date(m.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                  <span className="min-w-0 truncate text-ink-faint">{fmt(m.endedAt - m.startedAt)} · {m.writes} edit{m.writes === 1 ? "" : "s"} · {m.agents.length} agent{m.agents.length === 1 ? "" : "s"}{m.ended ? "" : " · in progress"}</span>
                </button>
              </li>
            ))}
          </ul>
      )}
      {rec && replay && (
        <div className="mt-1.5 space-y-1.5" role="group" aria-label="Session replay">
          <div className="flex items-center gap-2">
            <button onClick={() => { if (replay.t >= rec.endedAt) { tRef.current = rec.startedAt; onReplay({ events: rec.events, t: rec.startedAt }); } setPlaying((p) => !p); }} aria-label={playing ? "Pause" : "Play"} className="rounded bg-raised p-1 text-ink hover:text-accent">
              {playing ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <input type="range" aria-label="Replay time" className="min-w-0 flex-1 accent-[var(--color-accent)]" min={rec.startedAt} max={Math.max(rec.endedAt, rec.startedAt + 1)} value={replay.t}
              onChange={(e) => { const t = Number(e.target.value); tRef.current = t; setPlaying(false); onReplay({ events: rec.events, t }); }} />
            <span className="shrink-0 tabular-nums text-ink-faint">{fmt(replay.t - rec.startedAt)} / {fmt(rec.endedAt - rec.startedAt)}</span>
          </div>
          <div className="flex items-center gap-1 text-ink-faint">Speed
            {SPEEDS.map((s) => <button key={s} onClick={() => setSpeed(s)} aria-pressed={speed === s} className={`rounded px-1.5 py-0.5 ${speed === s ? "bg-accent text-void" : "bg-raised text-ink-dim"}`}>{s}×</button>)}
          </div>
          <div className="text-ink-faint">Replaying a recording, not live. New blocks show as dashed drafts; the analysed uncommitted view is not recorded.</div>
        </div>
      )}
    </div>
  );
}
