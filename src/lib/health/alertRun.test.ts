import { describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import type { AlertWebhook } from "./alert";
import { checkAndSendAlerts } from "./alertRun";
import type { RuntimeBucket } from "./signals";

// real "now", not a fixed calendar date: Persist.putBuckets applies its own retention filter against real wall-clock
// time (RETENTION_MS), so a long-fixed historical timestamp here would get silently dropped on write
const NOW = Date.now();
const STEP = 5 * 60_000;
const REPO = "acme/shop";
const webhook = (over: Partial<AlertWebhook> = {}): AlertWebhook => ({ url: "https://example.com/hook", secret: "s3cr3t", createdBy: "alice", createdAt: 1, lastStates: {}, ...over });

/** 10 healthy buckets then 2 failing ones, ending at NOW */
const seriesBad = (key: string, source = "otlp"): RuntimeBucket[] =>
  Array.from({ length: 12 }, (_, i) => ({ source, key, ts: NOW - (11 - i) * STEP, errors: i >= 10 ? 20 : 0.3, requests: 100, p95Ms: 40 }));
const seriesOk = (key: string, source = "otlp"): RuntimeBucket[] =>
  Array.from({ length: 12 }, (_, i) => ({ source, key, ts: NOW - (11 - i) * STEP, errors: 0.3, requests: 100, p95Ms: 40 }));

describe("checkAndSendAlerts", () => {
  it("never alerts on a metric peak either", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook());
    await store.putBuckets(REPO, seriesBad("shop|active_users", "otlp-metric"));
    const f = vi.fn();
    expect(await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW })).toEqual({ sent: 0, failed: 0 });
    expect(f).not.toHaveBeenCalled();
  });
  it("never alerts on per-link rollups: they describe links, not services", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook());
    await store.putBuckets(REPO, seriesBad("shop|db|postgresql", "otlp-edge"));
    const f = vi.fn();
    expect(await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW })).toEqual({ sent: 0, failed: 0 });
    expect(f).not.toHaveBeenCalled();
  });

  it("does nothing, and makes no network call, when no webhook is configured", async () => {
    const store = memoryPersist();
    await store.putBuckets(REPO, seriesBad("api"));
    const f = vi.fn();
    const r = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW });
    expect(r).toEqual({ sent: 0, failed: 0 });
    expect(f).not.toHaveBeenCalled();
  });

  it("sends exactly one signed alert on a transition, and persists the new state", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook());
    await store.putBuckets(REPO, seriesBad("api"));
    const f = vi.fn(async (...args: [RequestInfo | URL, RequestInit?]) => { void args; return new Response(null, { status: 200 }); });
    const r = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f as unknown as typeof fetch, now: NOW });
    expect(r).toEqual({ sent: 1, failed: 0 });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://example.com/hook");
    const headers = init!.headers as Record<string, string>;
    expect(headers["x-twin-signature-256"]).toMatch(/^sha256=/);
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ repo: REPO, source: "otlp", label: "api", state: "failing" });
    expect(await store.getAlertWebhook(REPO)).toMatchObject({ lastStates: { "otlp:api": "failing" } });
  });

  it("never re-sends while the state stays the same on the next check, and never even rewrites the stored config", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook({ lastStates: { "otlp:api": "failing" } }));
    await store.putBuckets(REPO, seriesBad("api"));
    const put = vi.spyOn(store, "putAlertWebhook");
    const f = vi.fn(async () => new Response(null, { status: 200 }));
    const r = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW });
    expect(r).toEqual({ sent: 0, failed: 0 });
    expect(f).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("a failed delivery keeps the OLD recorded state, so the same transition is retried next time, not dropped", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook());
    await store.putBuckets(REPO, seriesBad("api"));
    const dead = vi.fn(async () => new Response(null, { status: 500 }));
    const r1 = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: dead, now: NOW });
    expect(r1).toEqual({ sent: 0, failed: 1 });
    expect(await store.getAlertWebhook(REPO)).toMatchObject({ lastStates: {} }); // never marked as alerted

    const ok = vi.fn(async () => new Response(null, { status: 200 }));
    const r2 = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: ok, now: NOW });
    expect(r2).toEqual({ sent: 1, failed: 0 }); // retried and this time delivered
  });

  it("sends one alert per transitioning series when more than one source is mapped for this repo", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook());
    await store.putBuckets(REPO, [...seriesBad("api"), ...seriesOk("web")]);
    const f = vi.fn(async () => new Response(null, { status: 200 }));
    const r = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW });
    expect(r).toEqual({ sent: 1, failed: 0 }); // "web" stayed nominal: a clean first reading is not news
  });

  it("a network error (not just a non-2xx) is also treated as a failed delivery, not thrown", async () => {
    const store = memoryPersist();
    await store.putAlertWebhook(REPO, webhook());
    await store.putBuckets(REPO, seriesBad("api"));
    const f = vi.fn(async () => { throw new Error("DNS failure"); });
    const r = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW });
    expect(r).toEqual({ sent: 0, failed: 1 });
  });

  describe("T3: the guardrail", () => {
    it("auto-pauses this repo's own scheduled re-scan on a transition into failing, and the alert says so", async () => {
      const store = memoryPersist();
      await store.putAlertWebhook(REPO, webhook());
      await store.putBuckets(REPO, seriesBad("api"));
      await store.putSchedule(REPO, { cadence: "daily", enabledBy: "alice", enabledAt: 1 });
      const f = vi.fn(async (...args: [RequestInfo | URL, RequestInit?]) => { void args; return new Response(null, { status: 200 }); });
      await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f as unknown as typeof fetch, now: NOW });

      const schedule = await store.getSchedule(REPO);
      expect(schedule).toMatchObject({ pausedBy: "guardrail", pausedAt: NOW });
      const body = JSON.parse(String(f.mock.calls[0][1]!.body));
      expect(body.scheduleAutoPaused).toBe(true);
    });

    it("never pauses on a mere degraded transition, only on failing", async () => {
      const store = memoryPersist();
      await store.putAlertWebhook(REPO, webhook());
      // a modest, not-yet-failing anomaly: enough to transition to degraded, never failing
      await store.putBuckets(REPO, Array.from({ length: 12 }, (_, i) => ({ source: "otlp", key: "api", ts: NOW - (11 - i) * STEP, errors: 0.2, requests: 100, p95Ms: i >= 10 ? 90 : 40 })));
      await store.putSchedule(REPO, { cadence: "daily", enabledBy: "alice", enabledAt: 1 });
      const f = vi.fn(async () => new Response(null, { status: 200 }));
      const r = await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW });
      expect(r.sent).toBe(1);
      expect(await store.getSchedule(REPO)).toEqual({ cadence: "daily", enabledBy: "alice", enabledAt: 1 }); // untouched
    });

    it("never re-pauses an already-paused schedule, and never touches a repo with no schedule at all", async () => {
      const store = memoryPersist();
      await store.putAlertWebhook(REPO, webhook());
      await store.putBuckets(REPO, seriesBad("api"));
      await store.putSchedule(REPO, { cadence: "daily", enabledBy: "alice", enabledAt: 1, pausedBy: "guardrail", pausedAt: 500 });
      const f = vi.fn(async () => new Response(null, { status: 200 }));
      await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f, now: NOW });
      expect(await store.getSchedule(REPO)).toMatchObject({ pausedAt: 500 }); // untouched, not re-stamped with NOW

      await store.putSchedule(REPO, null);
      await store.putAlertWebhook(REPO, webhook());
      const f2 = vi.fn(async (...args: [RequestInfo | URL, RequestInit?]) => { void args; return new Response(null, { status: 200 }); });
      await checkAndSendAlerts(REPO, "https://app.example.com", { store, fetch: f2 as unknown as typeof fetch, now: NOW });
      expect(await store.getSchedule(REPO)).toBeNull();
      const body2 = JSON.parse(String(f2.mock.calls[0][1]!.body));
      expect(body2.scheduleAutoPaused).toBeUndefined();
    });
  });
});
