import { describe, expect, it } from "vitest";
import { ALLOWED_METRICS, bucketsFromMetrics, MetricsBody, peakOf } from "./otlp-metrics";

const NOW = Date.UTC(2026, 11, 18, 10, 7, 0);
const nano = (ms: number) => `${ms}000000`;
const body = (metrics: unknown[], svc: string | null = "vaanam-web") => MetricsBody.parse({
  resourceMetrics: [{ resource: svc ? { attributes: [{ key: "service.name", value: { stringValue: svc } }] } : undefined, scopeMetrics: [{ metrics }] }],
});
const gauge = (name: string, points: { v: number; at?: number; attrs?: Record<string, string> }[]) => ({
  name, gauge: { dataPoints: points.map((p) => ({ asInt: String(p.v), timeUnixNano: nano(p.at ?? NOW), attributes: Object.entries(p.attrs ?? {}).map(([key, v]) => ({ key, value: { stringValue: v } })) })) },
});

describe("bucketsFromMetrics", () => {
  it("keeps active_users as the PEAK of its 5-minute bucket, never a sum", () => {
    const out = bucketsFromMetrics(body([gauge("active_users", [{ v: 40 }, { v: 55, at: NOW + 15_000 }, { v: 48, at: NOW + 30_000 }])]), NOW);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ source: "otlp-metric", key: "vaanam-web|active_users" });
    expect(peakOf(out[0])).toBe(55);
  });
  it("splits into one bucket per 5 minutes", () => {
    const out = bucketsFromMetrics(body([gauge("active_users", [{ v: 10, at: NOW - 600_000 }, { v: 20 }])]), NOW);
    expect(out.map(peakOf).sort()).toEqual([10, 20]);
    expect(new Set(out.map((b) => b.ts)).size).toBe(2);
  });
  it("reads asDouble and a sum-typed metric too", () => {
    const out = bucketsFromMetrics(body([{ name: "active_users", sum: { dataPoints: [{ asDouble: 12.5, timeUnixNano: nano(NOW) }] } }]), NOW);
    expect(peakOf(out[0])).toBe(12.5);
  });
  it("drops every metric that is not on the allowlist", () => {
    expect(Object.keys(ALLOWED_METRICS)).toEqual(["active_users"]);
    expect(bucketsFromMetrics(body([gauge("process.cpu.time", [{ v: 9 }]), gauge("user.email.count", [{ v: 9 }])]), NOW)).toEqual([]);
  });
  it("never keeps a data-point attribute: no user id, route or label can ride along", () => {
    const out = bucketsFromMetrics(body([gauge("active_users", [{ v: 3, attrs: { "enduser.id": "user-42", email: "a@b.c" } }])]), NOW);
    expect(JSON.stringify(out)).not.toMatch(/user-42|a@b\.c|enduser|email/);
  });
  it("ignores negative, huge and non-numeric values, and a point stamped far in the future", () => {
    const out = bucketsFromMetrics(body([gauge("active_users", [{ v: -1 }, { v: 2e9 }, { v: 7, at: NOW + 86_400_000 }]), { name: "active_users", gauge: { dataPoints: [{ asInt: "abc", timeUnixNano: nano(NOW) }] } }]), NOW);
    expect(out).toEqual([]);
  });
  it("ignores a resource with no service name, and caps the distinct series", () => {
    expect(bucketsFromMetrics(body([gauge("active_users", [{ v: 1 }])], null), NOW)).toEqual([]);
    const many = MetricsBody.parse({ resourceMetrics: Array.from({ length: 150 }, (_, i) => ({ resource: { attributes: [{ key: "service.name", value: { stringValue: `svc${i}` } }] }, scopeMetrics: [{ metrics: [gauge("active_users", [{ v: 1 }])] }] })) });
    expect(bucketsFromMetrics(many, NOW)).toHaveLength(100);
  });
});
