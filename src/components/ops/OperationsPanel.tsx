"use client";

import { useEffect, useState } from "react";
import type { ServiceOps } from "@/lib/ops/operations";

const ago = (ts: number | null, now: number) => {
  if (!ts) return "no data yet";
  const m = Math.round((now - ts) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
const num = (v: number | null, d = 0) => (v === null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(d));

/** An hourly bar strip: height = value against the strip's own peak. Gaps (no data that hour) stay empty, never drawn as zero. */
function Bars({ values, color, label }: { values: (number | null)[]; color: string; label: string }) {
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  return (
    <div>
      <div className="flex h-9 items-end gap-px border-b border-line" role="img" aria-label={label}>
        {values.map((v, i) => (
          <span key={i} className="min-w-[2px] flex-1 rounded-t-sm" style={{ height: v === null ? 0 : `${Math.max(6, (v / max) * 100)}%`, background: color, opacity: v === null ? 0 : 0.85 }} />
        ))}
      </div>
      <div className="mt-0.5 flex justify-between text-[10px] text-ink-faint"><span>{values.length} h ago</span><span>now</span></div>
    </div>
  );
}

function Stat({ label, value, unit, tone, testId }: { label: string; value: string; unit?: string; tone?: string; testId?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wider text-ink-faint">{label}</div>
      <div className="font-mono text-xl leading-tight" style={{ color: tone }} data-testid={testId}>{value}{unit && <span className="ml-1 text-[11px] text-ink-dim">{unit}</span>}</div>
    </div>
  );
}

/** Mission control for operations: who is using each service right now, how much traffic, how many errors, how fast. */
export function OperationsPanel({ repo, onClose }: { repo: string; onClose: () => void }) {
  const [data, setData] = useState<{ services: ServiceOps[]; hours: number; at: number } | null | "error">(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`/api/operations?repo=${encodeURIComponent(repo)}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((j) => { if (alive) setData(j); }).catch(() => { if (alive) setData("error"); });
    void load();
    const t = setInterval(load, 10_000);
    return () => { alive = false; clearInterval(t); };
  }, [repo]);

  const now = data && data !== "error" ? data.at : 0;
  return (
    <div className="pointer-events-auto absolute bottom-12 left-[19.5rem] right-4 z-20 max-h-[60vh] overflow-y-auto rounded-xl border border-line bg-surface/95 p-3 text-xs backdrop-blur" data-testid="operations-panel">
      <div className="mb-2 flex items-center gap-3">
        <span className="font-semibold text-ink">Operations</span>
        <span className="text-ink-faint">users, traffic, errors and speed per service · refreshes every 10 s</span>
        <button type="button" aria-label="Close operations" onClick={onClose} className="ml-auto rounded px-1.5 py-0.5 text-ink-faint hover:text-ink">✕</button>
      </div>
      {data === "error" && <p className="py-3 text-ink-faint">The operating numbers could not be loaded.</p>}
      {data && data !== "error" && data.services.length === 0 && (
        <p className="py-3 text-ink-dim">
          Nothing is being reported yet. Send OpenTelemetry traces to <span className="font-mono">/api/otlp/v1/traces</span> for traffic, errors and speed, and an
          <span className="font-mono"> active_users</span> gauge to <span className="font-mono">/api/otlp/v1/metrics</span> for the number of people active. docs/LIVE-OPS.md has the steps.
        </p>
      )}
      {data && data !== "error" && data.services.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.services.map((s) => (
            <li key={s.service} className="rounded-lg border border-line bg-raised/50 p-3" data-testid={`ops-${s.service}`}>
              <div className="mb-2 flex items-baseline gap-2">
                <span className="truncate font-medium text-ink">{s.service}</span>
                <span className="ml-auto shrink-0 text-ink-faint">{ago(s.lastSeen, now)}</span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                <Stat label="Users now" value={num(s.usersNow)} tone="var(--color-accent)" testId="ops-users-now" />
                <Stat label="Requests" value={num(s.requestsPerMin, 1)} unit="/min" />
                <Stat label="Errors" value={s.errorRate === null ? "–" : `${(s.errorRate * 100).toFixed(1)}`} unit="%" tone={s.errorRate !== null && s.errorRate > 0.05 ? "var(--color-failing)" : undefined} />
                <Stat label="p95" value={num(s.p95Ms)} unit="ms" />
              </div>
              {s.usersNow === null && s.usersPeak !== null && <p className="mt-1.5 text-ink-faint">No user count in the last 15 minutes (peak {num(s.usersPeak)} in the last {data.hours} h).</p>}
              {s.usersSeries.some((v) => v !== null) && <div className="mt-2"><div className="mb-0.5 text-[11px] text-ink-faint">Active users, per hour (peak {num(s.usersPeak)})</div><Bars values={s.usersSeries} color="var(--color-accent)" label="Active users per hour" /></div>}
              {s.reqSeries.some((v) => v !== null) && <div className="mt-2"><div className="mb-0.5 text-[11px] text-ink-faint">Requests per minute, per hour</div><Bars values={s.reqSeries} color="var(--color-nominal)" label="Requests per minute per hour" /></div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
