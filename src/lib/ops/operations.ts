import type { RuntimeBucket } from "@/lib/health/signals";

/** What a mission-control screen shows for each service: who is using it right now, how much traffic, how many errors, how fast. */
export interface ServiceOps {
  service: string;
  /** active users in the latest 5-minute bucket, if one arrived in the last 15 minutes; null = nothing recent (not "zero") */
  usersNow: number | null;
  usersPeak: number | null;
  /** one value per hour over the window, oldest first; null = no data that hour */
  usersSeries: (number | null)[];
  /** requests per minute, averaged over the last 15 minutes */
  requestsPerMin: number | null;
  /** errors / requests over the last 15 minutes, 0..1 */
  errorRate: number | null;
  p95Ms: number | null;
  reqSeries: (number | null)[];
  /** epoch ms of the newest data of either kind */
  lastSeen: number | null;
}

const RECENT_MS = 15 * 60_000;
const HOUR = 3_600_000;

/**
 * Reduces stored rollups to a per-service view. Reads two sources only: "otlp" (requests, errors, latency from traces) and
 * "otlp-metric" (the active_users peak). Link rollups and everything else are ignored.
 */
export function operations(buckets: RuntimeBucket[], now: number, hours = 24): ServiceOps[] {
  const from = now - hours * HOUR;
  const by = new Map<string, { traces: RuntimeBucket[]; users: RuntimeBucket[] }>();
  const slot = (svc: string) => by.get(svc) ?? by.set(svc, { traces: [], users: [] }).get(svc)!;
  for (const b of buckets) {
    if (b.ts < from || b.ts > now) continue;
    if (b.source === "otlp") slot(b.key).traces.push(b);
    else if (b.source === "otlp-metric") {
      const [svc, metric] = b.key.split("|");
      if (svc && metric === "active_users") slot(svc).users.push(b);
    }
  }
  const series = (rows: RuntimeBucket[], pick: (b: RuntimeBucket) => number, agg: "max" | "mean") => {
    const cells: number[][] = Array.from({ length: hours }, () => []);
    for (const b of rows) cells[Math.min(hours - 1, Math.floor((b.ts - from) / HOUR))].push(pick(b));
    return cells.map((c) => (c.length ? (agg === "max" ? Math.max(...c) : c.reduce((a, x) => a + x, 0) / c.length) : null));
  };
  const recent = (rows: RuntimeBucket[]) => rows.filter((b) => b.ts >= now - RECENT_MS);

  return [...by.entries()].map(([service, { traces, users }]): ServiceOps => {
    const rt = recent(traces);
    const req = rt.reduce((a, b) => a + (b.requests ?? 0), 0);
    const err = rt.reduce((a, b) => a + (b.errors ?? 0), 0);
    const lastUser = [...recent(users)].sort((a, b) => b.ts - a.ts)[0];
    const newest = Math.max(0, ...traces.map((b) => b.ts), ...users.map((b) => b.ts));
    return {
      service,
      usersNow: lastUser ? lastUser.p95Ms ?? 0 : null,
      usersPeak: users.length ? Math.max(...users.map((b) => b.p95Ms ?? 0)) : null,
      usersSeries: series(users, (b) => b.p95Ms ?? 0, "max"),
      requestsPerMin: rt.length ? req / rt.length : null,
      errorRate: rt.length && req > 0 ? Math.min(1, err / req) : rt.length ? 0 : null,
      p95Ms: rt.length ? Math.max(...rt.map((b) => b.p95Ms ?? 0)) || null : null,
      reqSeries: series(traces, (b) => b.requests ?? 0, "mean"),
      lastSeen: newest || null,
    };
  }).sort((a, b) => (b.usersNow ?? -1) - (a.usersNow ?? -1) || (b.requestsPerMin ?? -1) - (a.requestsPerMin ?? -1) || a.service.localeCompare(b.service));
}
