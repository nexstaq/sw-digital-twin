import { z } from "zod";
import type { RuntimeBucket } from "@/lib/health/signals";
import { BUCKET_MS } from "@/lib/persist/types";

/**
 * OTLP/HTTP **JSON** metrics -> 5-minute peaks per service, for an ALLOWLIST of metric names. Everything else in the payload
 * is discarded on arrival: other metrics, every data-point attribute (so no user id, route or label can ride along), exemplars.
 *
 * "active_users" is a plain count the app computes (people active in the last few minutes). It carries no identifiers.
 * A gauge is not additive, so a bucket keeps the PEAK seen in it, never a sum: an app that reports every 15 s, or
 * resends a batch, must not inflate the number. Stored as source "otlp-metric", key "service|metric", and the peak lives in
 * `p95Ms` (the one column the stores already merge with max); read it with `peakOf`.
 */
export const METRIC_SOURCE = "otlp-metric";
export const ALLOWED_METRICS: Record<string, { label: string; unit: string }> = {
  active_users: { label: "Active users", unit: "users" },
};
const MAX_SERIES = 100;
const MAX_VALUE = 1_000_000_000;

const Point = z.object({
  timeUnixNano: z.union([z.string(), z.number()]).optional(),
  asInt: z.union([z.string(), z.number()]).optional(),
  asDouble: z.number().optional(),
}).passthrough();
const Kind = z.object({ dataPoints: z.array(Point).optional() }).passthrough();
const Attr = z.object({ key: z.string(), value: z.object({ stringValue: z.string().optional() }).passthrough() });
export const MetricsBody = z.object({
  resourceMetrics: z.array(z.object({
    resource: z.object({ attributes: z.array(Attr).optional() }).optional(),
    scopeMetrics: z.array(z.object({
      metrics: z.array(z.object({ name: z.string(), gauge: Kind.optional(), sum: Kind.optional() }).passthrough()).optional(),
    })).optional(),
  })),
});

const nanosToMs = (n: string | number) => (typeof n === "number" ? Math.trunc(n / 1e6) : Number(n.length > 6 ? n.slice(0, -6) : "0"));
const clip = (v: string) => v.replace(/[\u0000-\u001f|]/g, " ").trim().slice(0, 100);

export function bucketsFromMetrics(body: z.infer<typeof MetricsBody>, now = Date.now()): RuntimeBucket[] {
  const acc = new Map<string, RuntimeBucket>();
  for (const rm of body.resourceMetrics) {
    const svc = rm.resource?.attributes?.find((a) => a.key === "service.name")?.value.stringValue;
    if (!svc) continue;
    for (const sm of rm.scopeMetrics ?? []) for (const m of sm.metrics ?? []) {
      if (!ALLOWED_METRICS[m.name]) continue;
      for (const p of [...(m.gauge?.dataPoints ?? []), ...(m.sum?.dataPoints ?? [])]) {
        const v = p.asDouble ?? (p.asInt !== undefined ? Number(p.asInt) : NaN);
        if (!Number.isFinite(v) || v < 0 || v > MAX_VALUE) continue;
        const at = p.timeUnixNano !== undefined ? nanosToMs(p.timeUnixNano) : now;
        if (!Number.isFinite(at) || at > now + 5 * 60_000) continue; // a clock far in the future would plant a bucket nobody can age out
        const ts = Math.floor(at / BUCKET_MS) * BUCKET_MS;
        const key = `${clip(svc)}|${m.name}`;
        const k = `${key}\u0000${ts}`;
        const cur = acc.get(k);
        if (cur) cur.p95Ms = Math.max(cur.p95Ms ?? 0, v);
        else if (acc.size < MAX_SERIES) acc.set(k, { source: METRIC_SOURCE, key, ts, p95Ms: v });
      }
    }
  }
  return [...acc.values()];
}

/** The peak a metric bucket holds. */
export const peakOf = (b: RuntimeBucket): number => b.p95Ms ?? 0;
