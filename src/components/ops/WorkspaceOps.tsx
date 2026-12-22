"use client";

import { ArrowLeft, EyeOff, Loader2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { AppOps } from "@/lib/ops/workspaceOps";

const subscribe = () => () => {};
const homeFromUrl = () => new URLSearchParams(window.location.search).get("home");

type Data = { name: string; home: string; apps: AppOps[]; hidden: number; partial: boolean; hours: number; at: number };
const num = (v: number | null, d = 0) => (v === null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(d));
const CRIT = { 1: "low", 2: "normal", 3: "critical" } as const;

function Stat({ label, value, unit, tone, testId }: { label: string; value: string; unit?: string; tone?: string; testId?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wider text-ink-faint">{label}</div>
      <div className="font-mono text-3xl leading-tight" style={{ color: tone }} data-testid={testId}>{value}{unit && <span className="ml-1 text-xs text-ink-dim">{unit}</span>}</div>
    </div>
  );
}

function AppCard({ app }: { app: AppOps }) {
  const restricted = app.repos.filter((r) => r.status === "restricted").length;
  const silent = app.services.length === 0;
  return (
    <li className="rounded-xl border border-line bg-surface p-4" data-testid={`app-${app.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold text-ink">{app.name}</h2>
        <span className="rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink-dim">{CRIT[app.criticality]}</span>
        {app.owner && <span className="text-xs text-ink-faint">owner {app.owner}</span>}
        <span className="ml-auto flex gap-3 text-xs">
          {app.environments.map((e) => (e.url ? <a key={e.name} href={e.url} className="text-accent hover:underline" rel="noreferrer" target="_blank">{e.name}</a> : <span key={e.name} className="text-ink-faint">{e.name}</span>))}
        </span>
      </div>

      {restricted === app.repos.length ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-ink-dim" data-testid="app-restricted"><EyeOff size={14} aria-hidden /> You can&apos;t see this application: you don&apos;t have access to its {restricted === 1 ? "repository" : "repositories"}.</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Users now" value={num(app.usersNow)} tone="var(--color-accent)" testId="app-users-now" />
            <Stat label="Requests" value={num(app.requestsPerMin, 1)} unit="/min" />
            <Stat label="Errors" value={app.errorRate === null ? "–" : (app.errorRate * 100).toFixed(1)} unit="%" tone={app.errorRate !== null && app.errorRate > 0.05 ? "var(--color-failing)" : undefined} />
            <Stat label="Slowest p95" value={num(app.p95Ms)} unit="ms" />
          </div>
          {app.usersNow === null && app.usersPeak !== null && <p className="mt-2 text-xs text-ink-faint">No user count in the last 15 minutes (peak {num(app.usersPeak)}).</p>}
          {silent ? (
            <p className="mt-3 text-xs text-ink-faint">Nothing is reporting for this application yet. See docs/LIVE-OPS.md to send traces and an <span className="font-mono">active_users</span> gauge.</p>
          ) : (
            <table className="mt-3 w-full text-xs">
              <thead><tr className="text-left text-ink-faint"><th className="py-1 font-normal">Service</th><th className="font-normal">Repository</th><th className="text-right font-normal">Users</th><th className="text-right font-normal">Req/min</th><th className="text-right font-normal">Errors</th><th className="text-right font-normal">p95</th></tr></thead>
              <tbody>
                {app.services.map((s) => (
                  <tr key={`${s.repo}|${s.service}`} className="border-t border-line">
                    <td className="py-1.5 font-medium text-ink">{s.service}</td>
                    <td className="font-mono text-ink-faint">{s.repo}</td>
                    <td className="text-right font-mono">{num(s.usersNow)}</td>
                    <td className="text-right font-mono">{num(s.requestsPerMin, 1)}</td>
                    <td className="text-right font-mono">{s.errorRate === null ? "–" : `${(s.errorRate * 100).toFixed(1)}%`}</td>
                    <td className="text-right font-mono">{num(s.p95Ms)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {restricted > 0 && <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-faint"><EyeOff size={12} aria-hidden /> {restricted} {restricted === 1 ? "repository" : "repositories"} of this application you can&apos;t see are left out.</p>}
        </>
      )}
    </li>
  );
}

/** The business view: each application of a workspace with its users, traffic, errors and speed, refreshed every 10 s. */
export function WorkspaceOps() {
  const home = useSyncExternalStore(subscribe, homeFromUrl, () => null);
  const [state, setState] = useState<{ data?: Data; error?: string; status?: number }>({});
  useEffect(() => {
    if (!home) return;
    let alive = true;
    const load = () => fetch(`/api/workspace/operations?home=${encodeURIComponent(home)}`).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (alive) setState(r.ok ? { data: j } : { error: j.error ?? "Could not load the workspace.", status: r.status });
    }).catch(() => { if (alive) setState({ error: "Could not load the workspace." }); });
    void load();
    const t = setInterval(load, 10_000);
    return () => { alive = false; clearInterval(t); };
  }, [home]);

  return (
    <main className="mx-auto min-h-dvh max-w-5xl px-5 py-6">
      <a href={home ? `/scan?repo=${encodeURIComponent(home)}` : "/repos"} className="inline-flex items-center gap-1.5 text-xs text-ink-dim hover:text-ink"><ArrowLeft size={12} aria-hidden /> Back to the map</a>
      {home && <a href={`/workspace/landscape?home=${encodeURIComponent(home)}`} className="ml-4 inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-xs text-accent hover:bg-raised" data-testid="to-landscape">Landscape: how the applications connect</a>}
      <h1 className="mt-3 text-xl font-semibold">{state.data?.name ?? "Workspace"}</h1>
      <p className="text-xs text-ink-faint">Mission control: every application, how many people are using it, and how it is doing.{state.data && ` Last ${state.data.hours} h · refreshes every 10 s.`}</p>

      {!home && <p className="mt-6 text-sm text-ink-dim">Open a workspace from its home repository: <span className="font-mono">/workspace?home=owner/name</span>.</p>}
      {home && !state.data && !state.error && <p className="mt-6 flex items-center gap-2 text-sm text-ink-dim"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</p>}
      {state.error && <p className="mt-6 rounded-lg border border-line bg-surface p-3 text-sm text-ink-dim" role="alert" data-testid="workspace-error">{state.error}</p>}
      {state.data && (
        <>
          {state.data.hidden > 0 && <p className="mt-3 rounded-lg bg-raised px-3 py-2 text-xs text-ink-dim" data-testid="workspace-hidden">{state.data.hidden} {state.data.hidden === 1 ? "repository" : "repositories"} in this workspace {state.data.hidden === 1 ? "is" : "are"} not visible to you, so {state.data.hidden === 1 ? "its" : "their"} numbers are left out.</p>}
          <ul className="mt-4 grid gap-4">{state.data.apps.map((a) => <AppCard key={a.id} app={a} />)}</ul>
        </>
      )}
    </main>
  );
}
