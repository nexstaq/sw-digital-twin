/**
 * One step of a request as one repository's exporter saw it. Kept only when TWIN_TRACE_HOPS=1, for HOP_TTL_MS, and only these fields:
 * ids, timings, and a name taken from an allowlist (a route template, a queue or topic name, a peer service name). Never a URL, query,
 * header, body, user id or any other attribute.
 */
export interface Hop {
  /** 32 hex characters (W3C trace id) */
  trace: string;
  /** 16 hex characters */
  span: string;
  /** the span that called this one, when the exporter sent it */
  parent?: string;
  /** what the span did, as the exporter's service.name called itself */
  service: string;
  kind: "server" | "client" | "producer" | "consumer";
  /** `POST /api/orders` (route template), `queue:orders`, or `peer:ledger` */
  op: string;
  /** unix ms */
  start: number;
  dur: number;
  error: boolean;
}

export const HOP_TTL_MS = 24 * 3_600_000;
export const MAX_HOPS_PER_REPO = 5_000;
export const MAX_HOPS_PER_BATCH = 500;

export const isTraceId = (s: string) => /^[0-9a-f]{32}$/.test(s) && !/^0+$/.test(s);
export const isSpanId = (s: string) => /^[0-9a-f]{16}$/.test(s) && !/^0+$/.test(s);

/** keeps the newest hops, drops expired ones and exact repeats (the same span sent twice) */
export function mergeHops(existing: Hop[], incoming: Hop[], now: number): Hop[] {
  const seen = new Set<string>();
  const out: Hop[] = [];
  for (const h of [...incoming, ...existing]) {
    if (h.start < now - HOP_TTL_MS) continue;
    const k = `${h.trace}:${h.span}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(h);
  }
  return out.sort((a, b) => b.start - a.start).slice(0, MAX_HOPS_PER_REPO);
}
