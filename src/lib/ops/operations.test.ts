import { describe, expect, it } from "vitest";
import type { RuntimeBucket } from "@/lib/health/signals";
import { operations } from "./operations";

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const M = 60_000;
const trace = (service: string, ago: number, o: Partial<RuntimeBucket> = {}): RuntimeBucket => ({ source: "otlp", key: service, ts: NOW - ago * M, requests: 10, errors: 0, p95Ms: 100, ...o });
const users = (service: string, ago: number, v: number): RuntimeBucket => ({ source: "otlp-metric", key: `${service}|active_users`, ts: NOW - ago * M, p95Ms: v });

describe("operations", () => {
  it("reports users now from the newest recent bucket, and the peak over the window", () => {
    const [s] = operations([users("web", 300, 90), users("web", 12, 40), users("web", 7, 55), users("web", 2, 48)], NOW);
    expect(s).toMatchObject({ service: "web", usersNow: 48, usersPeak: 90 });
  });
  it("says null, not zero, when no user count arrived recently: silence is not 'nobody is here'", () => {
    const [s] = operations([users("web", 120, 30)], NOW);
    expect(s.usersNow).toBeNull();
    expect(s.usersPeak).toBe(30);
  });
  it("computes requests per minute, error rate and the worst p95 over the last 15 minutes", () => {
    const [s] = operations([trace("api", 2, { requests: 20, errors: 2, p95Ms: 120 }), trace("api", 7, { requests: 10, errors: 1, p95Ms: 300 }), trace("api", 60, { requests: 999, errors: 999, p95Ms: 9999 })], NOW);
    expect(s.requestsPerMin).toBe(15);
    expect(s.errorRate).toBeCloseTo(3 / 30);
    expect(s.p95Ms).toBe(300);
  });
  it("has no error rate or latency without recent traffic, and a zero error rate when requests are healthy", () => {
    expect(operations([trace("api", 90)], NOW)[0]).toMatchObject({ requestsPerMin: null, errorRate: null, p95Ms: null });
    expect(operations([trace("api", 3, { errors: 0 })], NOW)[0].errorRate).toBe(0);
  });
  it("builds one value per hour, oldest first, with gaps as null", () => {
    const [s] = operations([users("web", 30, 10), users("web", 20, 25), users("web", 200, 7)], NOW, 6);
    expect(s.usersSeries).toHaveLength(6);
    expect(s.usersSeries.at(-1)).toBe(25); // the last slot is the past hour: the peak of 10 and 25
    expect(s.usersSeries.at(-2)).toBeNull(); // nothing arrived the hour before
    expect(s.usersSeries[2]).toBe(7); // 200 minutes ago
    expect(s.usersSeries.filter((v) => v === null)).toHaveLength(4);
  });
  it("keeps services apart, merges a service's two sources, and ignores link rollups and other metrics", () => {
    const out = operations([users("web", 1, 5), trace("web", 1), trace("api", 1), { source: "otlp-edge", key: "web|db|postgresql", ts: NOW - M, requests: 9 }, { source: "otlp-metric", key: "web|other", ts: NOW - M, p95Ms: 77 }], NOW);
    expect(out.map((s) => s.service)).toEqual(["web", "api"]);
    expect(out[0]).toMatchObject({ usersNow: 5, requestsPerMin: 10 });
  });
  it("ignores data from the future and from before the window", () => {
    expect(operations([users("web", -30, 99), users("web", 60 * 30, 99)], NOW)).toEqual([]);
  });
});
