"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowRight, Loader2, Lock, ShieldAlert, TrendingDown, TrendingUp, Users } from "lucide-react";
import type { OrgDashboard, RepoSummary } from "@/lib/org/dashboard";
import { SessionButton } from "./SessionButton";
import { useSession } from "./useSession";

const orgFromUrl = () => new URLSearchParams(window.location.search).get("org");

const GRADE_COLOR: Record<string, string> = { A: "text-nominal", B: "text-nominal", C: "text-degraded", D: "text-failing", F: "text-failing" };

function TrendIcon({ t }: { t: RepoSummary["scoreTrend"] }) {
  if (t === "up") return <span className="flex items-center gap-1 text-nominal"><TrendingUp size={12} aria-hidden />improving</span>;
  if (t === "down") return <span className="flex items-center gap-1 text-failing"><TrendingDown size={12} aria-hidden />worsening</span>;
  if (t === "flat") return <span className="text-ink-faint">unchanged</span>;
  return <span className="text-ink-faint">no trend yet</span>;
}

function RepoRow({ r }: { r: RepoSummary }) {
  return (
    <li>
      <a href={`/scan?repo=${encodeURIComponent(r.repo)}`} className="group flex items-center gap-4 rounded-xl border border-line bg-surface p-4 hover:border-accent/60">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono text-sm text-ink">{r.repo}</span>
            {r.private && <Lock size={11} className="shrink-0 text-ink-faint" aria-hidden />}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-ink-faint">
            {r.scanned ? <TrendIcon t={r.scoreTrend} /> : <span>Not scanned yet</span>}
            {r.recentAgentCommits > 0 && <span className="flex items-center gap-1 text-ink-dim"><Users size={11} aria-hidden />{r.recentAgentCommits} agent commit{r.recentAgentCommits === 1 ? "" : "s"} (24h)</span>}
            {r.pendingGate > 0 && <span className="flex items-center gap-1 text-failing"><ShieldAlert size={11} aria-hidden />{r.pendingGate} pending gate override{r.pendingGate === 1 ? "" : "s"}</span>}
          </div>
        </div>
        {r.scanned && <span className={`font-mono text-lg font-semibold ${GRADE_COLOR[r.grade] ?? "text-ink-dim"}`}>{r.grade}</span>}
        <ArrowRight size={14} className="text-ink-faint opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
      </a>
    </li>
  );
}

/** Z2: every repo this organisation has connected, one glance each - live agent activity, pending gate overrides, safety trend. */
export function OrgDashboardView() {
  const session = useSession();
  const org = useSyncExternalStore(() => () => {}, orgFromUrl, () => null);
  const [data, setData] = useState<OrgDashboard | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!org || !session?.user) return;
    let live = true;
    fetch(`/api/org/dashboard?org=${encodeURIComponent(org)}`, { cache: "no-store" })
      .then(async (r) => { const d = await r.json(); if (!live) return; if (!r.ok) setErr(d.error ?? "Could not load this organisation's dashboard."); else setData(d); })
      .catch(() => live && setErr("Could not load this organisation's dashboard."));
    return () => { live = false; };
  }, [org, session?.user]);

  if (!org) return <main className="mx-auto grid min-h-dvh max-w-md place-content-center px-6 text-center text-sm text-ink-dim">Name an organisation: <code>/org?org=acme</code></main>;

  return (
    <main className="mx-auto min-h-dvh max-w-3xl px-6 py-10">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{org}</h1>
          <p className="mt-1 text-sm text-ink-dim">Every connected repository&rsquo;s live security state, in one place.</p>
        </div>
        <SessionButton />
      </header>

      {session && !session.user && (
        <div className="mt-10 rounded-2xl border border-line bg-surface p-8 text-center">
          <Lock className="mx-auto text-ink-faint" size={28} aria-hidden />
          <p className="mt-3 text-sm text-ink-dim">Sign in with GitHub. This dashboard is limited to {org}&rsquo;s own owners and admins.</p>
          <a href={`/signin?returnTo=${encodeURIComponent(`/org?org=${org}`)}`} className="mt-5 inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-void">Sign in with GitHub</a>
        </div>
      )}

      {session?.user && (
        <section className="mt-8">
          {err && <p role="alert" className="text-sm text-failing">{err}</p>}
          {!data && !err && <p className="flex items-center gap-2 text-sm text-ink-dim"><Loader2 size={14} className="animate-spin" />Loading…</p>}
          {data && data.repos.length === 0 && <p className="text-sm text-ink-dim">No repository connected to this organisation yet.</p>}
          {data && data.repos.length > 0 && <ul className="grid gap-2" aria-label="Connected repositories">{data.repos.map((r) => <RepoRow key={r.repo} r={r} />)}</ul>}
        </section>
      )}
    </main>
  );
}
