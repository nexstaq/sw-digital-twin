"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ProcessViewData } from "@/lib/workspace/computeProcess";
import type { RecentTrace, TraceResult } from "@/lib/workspace/computeTrace";

const subscribe = () => () => {};
const traceFromUrl = () => new URLSearchParams(window.location.search).get("trace");
const when = (t: number) => new Date(t).toLocaleTimeString();
const KIND = { server: "received", client: "called", producer: "queued", consumer: "took from queue" } as const;

interface Reply { enabled: boolean; recent?: RecentTrace[]; result?: TraceResult; process?: string | null; error?: string }

/** Follow one request across the repositories, against the process on screen. The diagram is painted from `onResult`. */
export function TracePanel({ home, process, onResult, onClose }: { home: string; process: ProcessViewData | null; onResult: (r: TraceResult | null) => void; onClose: () => void }) {
  const urlTrace = useSyncExternalStore(subscribe, traceFromUrl, () => null);
  const [typed, setTyped] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [reply, setReply] = useState<Reply | null>(null);
  const [busy, setBusy] = useState(true);
  const input = typed ?? urlTrace ?? "";
  const trace = asked ?? urlTrace ?? "";
  const pid = process?.id;

  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ home, ...(trace ? { trace } : {}), ...(pid ? { process: pid } : {}) });
    fetch(`/api/workspace/process/trace?${q}`).then(async (r) => {
      const j: Reply = await r.json().catch(() => ({ enabled: false, error: "Could not load." }));
      if (!alive) return;
      setReply(r.ok ? j : { enabled: false, error: (j as { error?: string }).error ?? "Could not load." });
      onResult(r.ok && j.result?.found ? j.result : null);
      setBusy(false);
    }).catch(() => { if (alive) { setReply({ enabled: false, error: "Could not load." }); setBusy(false); } });
    return () => { alive = false; };
  }, [home, trace, pid, onResult]);

  const ask = (t: string) => { setBusy(true); setAsked(t.trim().toLowerCase()); };
  const res = reply?.result;
  const name = (id: string) => process?.steps.find((s) => s.id === id)?.name ?? id;

  return (
    <div data-testid="trace-panel">
      <div className="flex items-start gap-2"><h2 className="flex-1 text-sm font-semibold text-ink">Follow a request</h2><button type="button" onClick={onClose} aria-label="Close" className="text-ink-faint hover:text-ink">✕</button></div>
      {reply && !reply.enabled ? (
        <p className="mt-3 text-ink-dim" data-testid="trace-disabled">{reply.error ?? "Following a request is switched off. It keeps the ids and timings of a request's steps for a day, so it needs TWIN_TRACE_HOPS=1 on the server."}</p>
      ) : (
        <>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (input.trim()) ask(input); }}>
            <label className="sr-only" htmlFor="trace-id">Trace id</label>
            <input id="trace-id" value={input} onChange={(e) => setTyped(e.target.value)} placeholder="Trace id (32 letters and digits)" maxLength={64} spellCheck={false} className="min-w-0 flex-1 rounded-md border border-line bg-raised px-2 py-1.5 font-mono text-[11px] text-ink outline-none focus:border-accent" />
            <button type="submit" disabled={!input.trim() || busy} data-testid="trace-go" className="rounded-md bg-accent px-3 py-1.5 font-medium text-void disabled:opacity-50">Follow</button>
          </form>
          {busy && <p className="mt-3 flex items-center gap-2 text-ink-dim"><Loader2 size={12} className="animate-spin" aria-hidden /> Looking…</p>}
          {!busy && reply?.recent && (
            <div className="mt-4">
              <h3 className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Recent requests you can see</h3>
              {reply.recent.length === 0 ? <p className="mt-1 text-ink-dim" data-testid="trace-none">None in the last 24 hours. A repository sends traces with the OpenTelemetry exporter described in docs/WORKSPACES.md.</p> : (
                <ul className="mt-1 space-y-0.5">{reply.recent.map((t) => (
                  <li key={t.trace}><button type="button" onClick={() => { setTyped(t.trace); ask(t.trace); }} data-testid={`trace-recent-${t.trace.slice(0, 8)}`} className="w-full rounded-md px-2 py-1 text-left hover:bg-raised">
                    <span className="font-mono text-ink">{t.trace.slice(0, 12)}…</span> <span className="text-ink-faint">{when(t.startedAt)} · {t.spans} steps · {t.repos} {t.repos === 1 ? "repository" : "repositories"}{t.error ? " · error" : ""}</span>
                  </button></li>
                ))}</ul>
              )}
            </div>
          )}
          {!busy && res && (
            <div className="mt-4" data-testid="trace-result">
              <p className={`rounded-md px-2.5 py-2 ${res.found ? "bg-raised text-ink" : "text-ink-dim"}`} data-testid="trace-summary">{res.summary}</p>
              {res.found && <>
                <p className="mt-2 text-ink-faint">Started {when(res.startedAt!)}, took {res.totalMs} ms in the repositories you can see.{res.maybeHidden ? " Part of it may have gone on in a repository you cannot see." : ""}</p>
                {res.handoffs.filter((h) => h.status === "stopped").map((h) => <p key={`${h.from}>${h.to}`} className="mt-2 text-ink-dim" data-testid="trace-advice">{h.advice}</p>)}
                <h3 className="mt-4 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Steps</h3>
                <ul className="mt-1 space-y-0.5" data-testid="trace-steps">{res.steps.map((s) => (
                  <li key={s.id} className="flex gap-2"><span className="text-ink">{name(s.id)}</span><span className="ml-auto text-ink-faint">{s.status === "reached" ? `reached +${s.firstOffsetMs} ms` : s.status === "failed" ? `failed +${s.firstOffsetMs} ms` : s.status === "not-reached" ? "not reached" : s.note ?? "not checked"}</span></li>
                ))}</ul>
                <h3 className="mt-4 text-[11px] font-medium uppercase tracking-wider text-ink-faint">Spans in order</h3>
                <ul className="mt-1 space-y-1 font-mono text-[11px]" data-testid="trace-spans">{res.spans.map((s, i) => (
                  <li key={i} style={{ paddingLeft: Math.min(s.depth, 6) * 12 }} className={s.error ? "text-failing" : "text-ink-dim"}>
                    <span className="text-ink-faint">+{s.offsetMs} ms</span> {s.repo.split("/")[1]} {KIND[s.kind]} <span className="text-ink">{s.op}</span> <span className="text-ink-faint">{s.durMs} ms{s.error ? " · error" : ""}</span>
                  </li>
                ))}</ul>
                {res.notes.map((n, i) => <p key={i} className="mt-3 text-[11px] text-ink-faint">{n}</p>)}
              </>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
