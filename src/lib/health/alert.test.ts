import { describe, expect, it } from "vitest";
import type { RuntimeVerdict } from "./runtime";
import { alertWebhookUrl, buildAlertPayload, detectTransitions, newAlertSecret, signAlertPayload } from "./alert";

const verdict = (over: Partial<RuntimeVerdict> = {}): RuntimeVerdict => ({ state: "degraded", score: 0.6, reasons: ["Error rate 5% (normally 0.4%)"], spark: [0.1, 0.2], links: [], ...over });

describe("alertWebhookUrl", () => {
  it("accepts an ordinary https webhook URL, path and all (Slack-style)", () => {
    expect(alertWebhookUrl.parse("https://hooks.slack.com/services/T0/B0/XYZ")).toBe("https://hooks.slack.com/services/T0/B0/XYZ");
  });
  it("rejects http, embedded credentials, a raw IP, and garbage", () => {
    for (const bad of ["http://example.com/hook", "https://user:pass@example.com/hook", "https://127.0.0.1/hook", "not a url"]) {
      expect(() => alertWebhookUrl.parse(bad), bad).toThrow();
    }
  });
});

describe("signAlertPayload", () => {
  it("is the exact scheme this app already verifies GitHub's own webhooks with", () => {
    const sig = signAlertPayload("s3cr3t", '{"a":1}');
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
  });
  it("is deterministic and sensitive to both the secret and the body", () => {
    expect(signAlertPayload("a", "x")).toBe(signAlertPayload("a", "x"));
    expect(signAlertPayload("a", "x")).not.toBe(signAlertPayload("b", "x"));
    expect(signAlertPayload("a", "x")).not.toBe(signAlertPayload("a", "y"));
  });
});

describe("newAlertSecret", () => {
  it("is long enough and never repeats in practice", () => {
    const secrets = new Set(Array.from({ length: 20 }, () => newAlertSecret()));
    expect(secrets.size).toBe(20);
    for (const s of secrets) expect(s.length).toBeGreaterThanOrEqual(32);
  });
});

describe("detectTransitions", () => {
  it("alerts on a clean -> degraded transition", () => {
    const r = detectTransitions("a/b", { "otlp:api": verdict() }, { "otlp:api": "nominal" }, 1000);
    expect(r.events).toEqual([{ repo: "a/b", key: "otlp:api", state: "degraded", previousState: "nominal", reasons: verdict().reasons, ts: 1000 }]);
    expect(r.nextStates).toEqual({ "otlp:api": "degraded" });
  });
  it("never re-alerts while the state stays the same", () => {
    const r = detectTransitions("a/b", { "otlp:api": verdict() }, { "otlp:api": "degraded" }, 1000);
    expect(r.events).toEqual([]);
    expect(r.nextStates).toEqual({ "otlp:api": "degraded" });
  });
  it("alerts again on a further transition (degraded -> failing), and on recovery (failing -> nominal)", () => {
    const worse = detectTransitions("a/b", { "otlp:api": verdict({ state: "failing" }) }, { "otlp:api": "degraded" }, 1000);
    expect(worse.events[0]).toMatchObject({ state: "failing", previousState: "degraded" });
    const recovered = detectTransitions("a/b", { "otlp:api": verdict({ state: "nominal", reasons: [] }) }, { "otlp:api": "failing" }, 2000);
    expect(recovered.events[0]).toMatchObject({ state: "nominal", previousState: "failing" });
  });
  it("a data gap (unknown) never alerts either way, and never overwrites the last known state", () => {
    const r = detectTransitions("a/b", { "otlp:api": null }, { "otlp:api": "degraded" }, 1000);
    expect(r.events).toEqual([]);
    expect(r.nextStates).toEqual({ "otlp:api": "degraded" });
  });
  it("a series seen for the very first time: a clean baseline is not news, but an already-bad one is", () => {
    const clean = detectTransitions("a/b", { "otlp:api": verdict({ state: "nominal", reasons: [] }) }, {}, 1000);
    expect(clean.events).toEqual([]);
    const bad = detectTransitions("a/b", { "otlp:api": verdict({ state: "failing" }) }, {}, 1000);
    expect(bad.events[0]).toMatchObject({ state: "failing", previousState: "unknown" });
  });
  it("tracks every series independently: one transitioning never affects another's recorded state", () => {
    const r = detectTransitions("a/b", { "otlp:api": verdict(), "otlp:web": verdict({ state: "nominal", reasons: [] }) }, { "otlp:api": "nominal", "otlp:web": "nominal" }, 1000);
    expect(r.events.map((e) => e.key)).toEqual(["otlp:api"]);
    expect(r.nextStates).toEqual({ "otlp:api": "degraded", "otlp:web": "nominal" });
  });
});

describe("buildAlertPayload", () => {
  it("splits the series key into source and label, and links back to the app's own health page", () => {
    const e = { repo: "a/b", key: "otlp:checkout-api", state: "failing" as const, previousState: "nominal" as const, reasons: ["x"], ts: 1000 };
    const p = buildAlertPayload(e, "https://app.example.com") as Record<string, unknown>;
    expect(p).toMatchObject({ repo: "a/b", source: "otlp", label: "checkout-api", state: "failing", previousState: "nominal", reasons: ["x"], ts: 1000, url: "https://app.example.com/health?repo=a%2Fb" });
  });
  it("names the schedule pause (T3) only when one actually happened, never by default", () => {
    const e = { repo: "a/b", key: "otlp:api", state: "failing" as const, previousState: "nominal" as const, reasons: [], ts: 1000 };
    expect((buildAlertPayload(e, "https://x") as Record<string, unknown>).scheduleAutoPaused).toBeUndefined();
    expect((buildAlertPayload(e, "https://x", { scheduleAutoPaused: true }) as Record<string, unknown>).scheduleAutoPaused).toBe(true);
  });
});
