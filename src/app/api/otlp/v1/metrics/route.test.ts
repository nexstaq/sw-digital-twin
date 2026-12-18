import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import { resetRateLimits } from "@/lib/security/ratelimit";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
vi.mock("@/lib/github/bus", () => ({ poke: vi.fn() }));

import { poke } from "@/lib/github/bus";
import { POST } from "./route";

let store = memoryPersist();
const KEY = "otlp-ingest-key";
const payload = (v: number, extra: unknown[] = []) => ({ resourceMetrics: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "vaanam-web" } }] }, scopeMetrics: [{ metrics: [{ name: "active_users", gauge: { dataPoints: [{ asInt: String(v), timeUnixNano: `${Date.now()}000000`, attributes: [{ key: "enduser.id", value: { stringValue: "u-9" } }] }] } }, ...extra] }] }] });
const call = (o: { auth?: string | null; repo?: string | null; body?: unknown; ct?: string } = {}) => POST(new Request("http://x/api/otlp/v1/metrics", {
  method: "POST",
  headers: { ...(o.auth !== null ? { authorization: o.auth ?? `Bearer ${KEY}` } : {}), ...(o.repo !== null ? { "x-twin-repo": o.repo ?? "nexstaq/vaanam-web" } : {}), "content-type": o.ct ?? "application/json" },
  body: JSON.stringify(o.body ?? payload(5)),
}));

describe("POST /api/otlp/v1/metrics", () => {
  beforeEach(() => { resetRateLimits(); store = memoryPersist(); process.env.OTLP_INGEST_KEY = KEY; vi.mocked(poke).mockClear(); });
  afterEach(() => { delete process.env.OTLP_INGEST_KEY; });

  it("503 when ingest is off, 401 for a wrong key, 400 without a repo, 415 for protobuf", async () => {
    delete process.env.OTLP_INGEST_KEY;
    expect((await call()).status).toBe(503);
    process.env.OTLP_INGEST_KEY = KEY;
    expect((await call({ auth: "Bearer nope" })).status).toBe(401);
    expect((await call({ auth: null })).status).toBe(401);
    expect((await call({ repo: null })).status).toBe(400);
    expect((await call({ ct: "application/x-protobuf" })).status).toBe(415);
  });
  it("refuses a body that is not OTLP metrics", async () => {
    expect((await call({ body: { hello: 1 } })).status).toBe(400);
  });
  it("stores the peak of active_users for the repo, wakes viewers, and keeps no attribute", async () => {
    const r = await call({ body: payload(41) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ partialSuccess: {} });
    const all = await store.getBuckets("nexstaq/vaanam-web", 0);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ source: "otlp-metric", key: "vaanam-web|active_users", p95Ms: 41 });
    expect(JSON.stringify(all)).not.toMatch(/u-9|enduser/);
    expect(poke).toHaveBeenCalledWith("nexstaq/vaanam-web");
  });
  it("a resend or a second instance in the same bucket raises the peak at most, and never doubles it", async () => {
    await call({ body: payload(30) }); await call({ body: payload(30) }); await call({ body: payload(35) });
    const all = await store.getBuckets("nexstaq/vaanam-web", 0);
    expect(all).toHaveLength(1);
    expect(all[0].p95Ms).toBe(35);
  });
  it("accepts a payload with only metrics it does not keep, and stores nothing", async () => {
    const r = await call({ body: { resourceMetrics: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "x" } }] }, scopeMetrics: [{ metrics: [{ name: "process.cpu.time", gauge: { dataPoints: [{ asInt: "3" }] } }] }] }] } });
    expect(r.status).toBe(200);
    expect(await store.getBuckets("nexstaq/vaanam-web", 0)).toEqual([]);
  });
});
