import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { resetRateLimits } from "@/lib/security/ratelimit";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/github/bus", () => ({ poke: vi.fn() }));

import { poke } from "@/lib/github/bus";
import { POST } from "./route";

let store = memoryPersist();
const KEY = "otlp-ingest-key";
const span = (startMs: number, ms: number, o: Record<string, unknown> = {}) => ({ startTimeUnixNano: `${startMs}000000`, endTimeUnixNano: `${startMs + ms}000000`, kind: 2, ...o });
const body = (spans: unknown[], name = "api") => ({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: name } }] }, scopeSpans: [{ spans }] }] });

const call = (o: { auth?: string | null; repo?: string | null; payload?: unknown; contentType?: string } = {}) =>
  POST(new Request("http://x/api/otlp/v1/traces", {
    method: "POST",
    headers: { ...(o.auth !== null ? { authorization: o.auth ?? `Bearer ${KEY}` } : {}), ...(o.repo !== null ? { "x-twin-repo": o.repo ?? "acme/shop" } : {}), "content-type": o.contentType ?? "application/json" },
    body: JSON.stringify(o.payload ?? body([span(Date.now(), 5)])),
  }));

describe("POST /api/otlp/v1/traces", () => {
  beforeEach(() => { resetRateLimits(); store = memoryPersist(); process.env.OTLP_INGEST_KEY = KEY; vi.mocked(poke).mockClear(); });
  afterEach(() => { delete process.env.OTLP_INGEST_KEY; });

  it("keeps a link rollup next to the service rollup, from allowlisted attributes only", async () => {
    const t = Date.now();
    const attrs = (o: Record<string, string>) => ({ attributes: Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: v } })) });
    const payload = body([span(t, 20, { kind: 2, ...attrs({ "http.route": "/api/orders", "http.request.method": "POST", "enduser.id": "u-1" }) }), span(t, 8, { kind: 3, ...attrs({ "db.system": "postgresql", "db.statement": "SELECT secret" }) })]);
    expect((await call({ payload })).status).toBe(200);
    const all = await store.getBuckets("acme/shop", 0);
    expect(all.filter((b) => b.source === "otlp").map((b) => b.key)).toEqual(["api"]);
    expect(all.filter((b) => b.source === "otlp-edge").map((b) => b.key).sort()).toEqual(["api|db|postgresql", "api|route|POST /api/orders"]);
    expect(JSON.stringify(all)).not.toMatch(/u-1|SELECT secret/);
  });
  it("503s when ingest is not configured", async () => {
    delete process.env.OTLP_INGEST_KEY;
    expect((await call()).status).toBe(503);
  });
  it("refuses a wrong or missing key", async () => {
    expect((await call({ auth: null })).status).toBe(401);
    expect((await call({ auth: "Bearer wrong" })).status).toBe(401);
  });
  it("needs the x-twin-repo header, a well-formed one", async () => {
    expect((await call({ repo: null })).status).toBe(400);
    expect((await call({ repo: "not-a-repo" })).status).toBe(400);
  });
  it("only accepts JSON", async () => {
    expect((await call({ contentType: "application/x-protobuf" })).status).toBe(415);
  });
  it("rejects a payload that is not valid OTLP traces", async () => {
    expect((await call({ payload: { not: "otlp" } })).status).toBe(400);
  });
  it("stores buckets and pokes the live feed on a real batch", async () => {
    const r = await call({ repo: "acme/shop" });
    expect(r.status).toBe(200);
    expect(await (await store.getBuckets("acme/shop", 0)).length).toBeGreaterThan(0);
    expect(poke).toHaveBeenCalledWith("acme/shop");
  });
  // several healthy 5-minute buckets, then one already-bad one, before "now" (pre-seeded directly - one OTLP batch
  // only ever produces one new bucket, all essentially "now"). runtimeHealth only flags "failing" once the last TWO
  // consecutive buckets are bad (one bad bucket is never an incident by design), so this flood batch is deliberately
  // the SECOND bad bucket, completing the transition the live route is being asked to notice and alert on.
  const seedOneBadBucketAgo = async (repo: string) => {
    const STEP = 5 * 60_000;
    const base: object[] = [];
    for (let i = 0; i < 9; i++) base.push({ source: "otlp", key: "api", ts: Date.now() - (10 - i) * STEP, errors: 0.3, requests: 100, p95Ms: 40 });
    base.push({ source: "otlp", key: "api", ts: Date.now() - STEP, errors: 20, requests: 100, p95Ms: 40 });
    await store.putBuckets(repo, base as never);
  };

  it("sends a signed alert when a configured webhook's series transitions, without ever failing ingestion itself", async () => {
    await store.putAlertWebhook("acme/shop", { url: "https://example.com/hook", secret: "whsec_test", createdBy: "alice", createdAt: 1, lastStates: {} });
    await seedOneBadBucketAgo("acme/shop");
    const f = vi.fn(async () => new Response(null, { status: 200 }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = f as unknown as typeof fetch;
    try {
      // a flood of error spans: well above the absolute error-rate threshold, so this alone should transition the node
      const spans = Array.from({ length: 50 }, (_, i) => span(Date.now() + i, 1, { status: { code: 2 } }));
      const r = await call({ repo: "acme/shop", payload: body(spans) });
      expect(r.status).toBe(200);
      expect(f).toHaveBeenCalled();
    } finally { globalThis.fetch = realFetch; }
  });
  it("a webhook receiver that is down never fails or slows the ingestion response's success", async () => {
    await store.putAlertWebhook("acme/shop", { url: "https://example.com/hook", secret: "whsec_test", createdBy: "alice", createdAt: 1, lastStates: {} });
    await seedOneBadBucketAgo("acme/shop");
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => { throw new Error("connection refused"); }) as unknown as typeof fetch;
    try {
      const spans = Array.from({ length: 50 }, (_, i) => span(Date.now() + i, 1, { status: { code: 2 } }));
      const r = await call({ repo: "acme/shop", payload: body(spans) });
      expect(r.status).toBe(200);
    } finally { globalThis.fetch = realFetch; }
  });
});
