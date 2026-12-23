import { z } from "zod";
import type { RuntimeBucket } from "@/lib/health/signals";
import { BUCKET_MS } from "@/lib/persist/types";
import { isSpanId, isTraceId, MAX_HOPS_PER_BATCH, type Hop } from "@/lib/trace/types";

/**
 * OTLP/HTTP **JSON** traces -> 5-minute rollups per service.name. Spans are reduced on arrival and discarded:
 * what is kept is errors/min, requests/min and p95 latency, nothing else. Protobuf is not accepted (set
 * OTEL_EXPORTER_OTLP_PROTOCOL=http/json).
 */
const Attr = z.object({ key: z.string(), value: z.object({ stringValue: z.string().optional() }).passthrough() });
const Span = z.object({
  startTimeUnixNano: z.union([z.string(), z.number()]), endTimeUnixNano: z.union([z.string(), z.number()]),
  traceId: z.string().optional(), spanId: z.string().optional(),
  kind: z.number().optional(), status: z.object({ code: z.number().optional() }).optional(), parentSpanId: z.string().optional(),
  attributes: z.array(Attr).optional(),
});
export const TracesBody = z.object({
  resourceSpans: z.array(z.object({
    resource: z.object({ attributes: z.array(Attr).optional() }).optional(),
    scopeSpans: z.array(z.object({ spans: z.array(Span).optional() })).optional(),
  })),
});

/** unix nanoseconds (a string, since they overflow doubles) -> ms */
const nanosToMs = (n: string | number) => (typeof n === "number" ? Math.trunc(n / 1e6) : Number(n.length > 6 ? n.slice(0, -6) : "0"));
const SERVER = 2;

export function bucketsFromTraces(body: z.infer<typeof TracesBody>): RuntimeBucket[] {
  const acc = new Map<string, { key: string; ts: number; requests: number; errors: number; dur: number[] }>();
  for (const rs of body.resourceSpans) {
    const key = rs.resource?.attributes?.find((a) => a.key === "service.name")?.value.stringValue;
    if (!key) continue;
    for (const ss of rs.scopeSpans ?? []) for (const sp of ss.spans ?? []) {
      // count entry points, not every internal call: server spans, or root spans from SDKs that leave kind unset
      const entry = sp.kind === SERVER || ((sp.kind === undefined || sp.kind === 0) && !sp.parentSpanId);
      if (!entry) continue;
      const start = nanosToMs(sp.startTimeUnixNano);
      const end = nanosToMs(sp.endTimeUnixNano);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      const ts = Math.floor(start / BUCKET_MS) * BUCKET_MS;
      const k = `${key}\u0000${ts}`;
      const cur = acc.get(k) ?? acc.set(k, { key, ts, requests: 0, errors: 0, dur: [] }).get(k)!;
      cur.requests++;
      if (sp.status?.code === 2) cur.errors++;
      cur.dur.push(end - start);
    }
  }
  const mins = BUCKET_MS / 60_000;
  return [...acc.values()].map((a) => {
    const d = a.dur.sort((x, y) => x - y);
    return { source: "otlp", key: a.key, ts: a.ts, requests: a.requests / mins, errors: a.errors / mins, p95Ms: d[Math.min(d.length - 1, Math.floor(d.length * 0.95))] };
  });
}

/**
 * Per-link rollups, the same 5-minute shape, source "otlp-edge". Only an allowlist of attributes is read, and nothing else is
 * kept: no span, trace or user id, no URL, no query, no header, no body.
 *   db.system            -> a call to a data store          key  "service|db|postgresql"
 *   peer.service /       -> a call to another service       key  "service|peer|ledger"
 *     server.address (client spans)
 *   http.route (server)  -> a route that received traffic   key  "service|route|POST /api/orders"
 * The distinct links per batch are capped, so a hostile or broken sender cannot grow the store without limit.
 */
export const EDGE_SOURCE = "otlp-edge";
const MAX_EDGE_KEYS = 200;
const CLIENT = 3;
const clip = (v: string) => v.replace(/[\u0000-\u001f|]/g, " ").trim().slice(0, 100);

export function edgeBucketsFromTraces(body: z.infer<typeof TracesBody>): RuntimeBucket[] {
  const acc = new Map<string, { key: string; ts: number; requests: number; errors: number; dur: number[] }>();
  for (const rs of body.resourceSpans) {
    const svc = rs.resource?.attributes?.find((a) => a.key === "service.name")?.value.stringValue;
    if (!svc) continue;
    for (const ss of rs.scopeSpans ?? []) for (const sp of ss.spans ?? []) {
      const at = (k: string) => sp.attributes?.find((a) => a.key === k)?.value.stringValue;
      const method = (at("http.request.method") ?? at("http.method") ?? "").toUpperCase();
      const links: string[] = [];
      const db = at("db.system");
      if (db) links.push(`db|${clip(db).toLowerCase()}`);
      else if (sp.kind === CLIENT) { const peer = at("peer.service") ?? at("server.address"); if (peer) links.push(`peer|${clip(peer).toLowerCase()}`); }
      if (sp.kind === SERVER) { const route = at("http.route"); if (route) links.push(`route|${method ? `${clip(method)} ` : ""}${clip(route)}`); }
      if (!links.length) continue;
      const start = nanosToMs(sp.startTimeUnixNano), end = nanosToMs(sp.endTimeUnixNano);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      const ts = Math.floor(start / BUCKET_MS) * BUCKET_MS;
      for (const l of links) {
        const key = `${clip(svc)}|${l}`;
        const k = `${key}\u0000${ts}`;
        if (!acc.has(k) && acc.size >= MAX_EDGE_KEYS) continue;
        const cur = acc.get(k) ?? acc.set(k, { key, ts, requests: 0, errors: 0, dur: [] }).get(k)!;
        cur.requests++;
        if (sp.status?.code === 2) cur.errors++;
        cur.dur.push(end - start);
      }
    }
  }
  const mins = BUCKET_MS / 60_000;
  return [...acc.values()].map((a) => {
    const d = a.dur.sort((x, y) => x - y);
    return { source: EDGE_SOURCE, key: a.key, ts: a.ts, requests: a.requests / mins, errors: a.errors / mins, p95Ms: d[Math.min(d.length - 1, Math.floor(d.length * 0.95))] };
  });
}

/**
 * Hops: the steps of a request, so it can be followed across repositories (see src/lib/trace). Only called when TWIN_TRACE_HOPS=1.
 * A span is kept only when it can be given a name from an allowlist, so nothing else about it is read:
 *   server   with http.route                      -> "POST /api/orders"
 *   client   with peer.service or server.address  -> "peer:ledger"
 *   producer / consumer with messaging.destination.name -> "queue:orders"
 * Internal spans, database spans and spans without such a name are dropped. At most MAX_HOPS_PER_BATCH are taken from a batch.
 */
const PRODUCER = 4, CONSUMER = 5;
const KIND: Record<number, Hop["kind"]> = { [SERVER]: "server", [CLIENT]: "client", [PRODUCER]: "producer", [CONSUMER]: "consumer" };
const lowerHex = (v?: string) => (v ?? "").toLowerCase();

export function hopsFromTraces(body: z.infer<typeof TracesBody>): Hop[] {
  const out: Hop[] = [];
  for (const rs of body.resourceSpans) {
    const svc = rs.resource?.attributes?.find((a) => a.key === "service.name")?.value.stringValue;
    if (!svc) continue;
    for (const ss of rs.scopeSpans ?? []) for (const sp of ss.spans ?? []) {
      if (out.length >= MAX_HOPS_PER_BATCH) return out;
      const kind = sp.kind === undefined ? undefined : KIND[sp.kind];
      const trace = lowerHex(sp.traceId), span = lowerHex(sp.spanId);
      if (!kind || !isTraceId(trace) || !isSpanId(span)) continue;
      const at = (k: string) => sp.attributes?.find((a) => a.key === k)?.value.stringValue;
      let op: string | undefined;
      if (kind === "server") { const route = at("http.route"); if (route) { const m = (at("http.request.method") ?? at("http.method") ?? "").toUpperCase(); op = `${m ? `${clip(m)} ` : ""}${clip(route)}`; } }
      else if (kind === "client") { if (at("db.system")) continue; const peer = at("peer.service") ?? at("server.address"); if (peer) op = `peer:${clip(peer).toLowerCase()}`; }
      else { const dest = at("messaging.destination.name"); if (dest) op = `queue:${clip(dest)}`; }
      if (!op) continue;
      const start = nanosToMs(sp.startTimeUnixNano), end = nanosToMs(sp.endTimeUnixNano);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      const parent = lowerHex(sp.parentSpanId);
      out.push({ trace, span, ...(isSpanId(parent) ? { parent } : {}), service: clip(svc), kind, op, start, dur: end - start, error: sp.status?.code === 2 });
    }
  }
  return out;
}
