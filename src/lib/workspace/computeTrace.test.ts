import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import type { Hop } from "@/lib/trace/types";
import type { WorkspaceView } from "./assemble";
import type { ProcessViewData, StepView } from "./computeProcess";

vi.mock("@/lib/persist", () => ({ persist: () => store }));
import { followTrace, hopMatchesStep, recentTraces } from "./computeTrace";

let store = memoryPersist();
const NOW = 1_800_000_000_000;
const SHOP = "acme/shop", API = "acme/api", VAULT = "acme/vault";
const view = (restricted: string[] = []): WorkspaceView => ({
  name: "W", home: API, partial: false, hidden: restricted.length,
  apps: [SHOP, API, VAULT].map((r) => ({ id: r.split("/")[1], name: r, criticality: 2 as const, environments: [], repos: [{ repo: r, status: restricted.includes(r) ? ("restricted" as const) : ("ok" as const) }] })),
});
const step = (id: string, repo: string | undefined, block?: string, kind: StepView["kind"] = "http", status: StepView["status"] = "found"): StepView => ({ id, name: id.toUpperCase(), repo, block, kind, status });
const process_: ProcessViewData = {
  id: "p", name: "P",
  steps: [step("web", SHOP), step("orders", API, "POST /api/orders/{id}"), step("work", API, "queue:jobs", "queue"), step("audit", VAULT, "POST /api/audit")],
  handoffs: [
    { from: "web", to: "orders", kind: "http", status: "found", checks: [] },
    { from: "orders", to: "work", kind: "queue", status: "found", checks: [] },
    { from: "work", to: "audit", kind: "http", status: "found", checks: [] },
  ],
};
const TR = "a".repeat(32);
const hop = (n: number, kind: Hop["kind"], op: string, start: number, o: Partial<Hop> = {}): Hop => ({ trace: TR, span: n.toString(16).padStart(16, "0"), service: "svc", kind, op, start: NOW + start, dur: 10, error: false, ...o });

describe("followTrace", () => {
  beforeEach(() => { store = memoryPersist(); });

  it("rejects something that is not a trace id, and says so when nothing is found", async () => {
    expect((await followTrace(view(), process_, "nope", NOW)).summary).toContain("not a trace id");
    const r = await followTrace(view(), process_, "b".repeat(32), NOW);
    expect(r.found).toBe(false);
    expect(r.summary).toContain("No spans for this trace");
  });

  it("follows a request through every step, in order, with time since the start", async () => {
    await store.putHops(SHOP, [hop(1, "client", "peer:api", 0)], NOW);
    await store.putHops(API, [hop(2, "server", "POST /api/orders/[id]", 20, { parent: "0000000000000001" }), hop(3, "producer", "queue:jobs", 30, { parent: "0000000000000002" }), hop(4, "consumer", "queue:jobs", 200)], NOW);
    await store.putHops(VAULT, [hop(5, "server", "POST /api/audit", 230)], NOW);
    const r = await followTrace(view(), process_, TR.toUpperCase(), NOW);
    expect(r.found).toBe(true);
    expect(r.steps.map((s) => `${s.id}:${s.status}`)).toEqual(["web:reached", "orders:reached", "work:reached", "audit:reached"]);
    expect(r.handoffs.map((h) => h.status)).toEqual(["followed", "followed", "followed"]);
    expect(r.handoffs[1].afterMs).toBe(180);
    expect(r.spans.map((s) => s.offsetMs)).toEqual([0, 20, 30, 200, 230]);
    expect(r.spans.find((s) => s.op === "POST /api/orders/[id]")).toMatchObject({ depth: 1, step: "orders" });
    expect(r.summary).toBe("It reached every step that can be checked.");
  });

  it("says where it stopped, and what usually causes it, when the consumer never reports the trace", async () => {
    await store.putHops(SHOP, [hop(1, "client", "peer:api", 0)], NOW);
    await store.putHops(API, [hop(2, "server", "POST /api/orders/7", 20), hop(3, "producer", "queue:jobs", 30)], NOW);
    const r = await followTrace(view(), process_, TR, NOW);
    expect(r.steps.map((s) => s.status)).toEqual(["reached", "reached", "not-reached", "not-reached"]);
    expect(r.handoffs[1]).toMatchObject({ status: "stopped" });
    expect(r.handoffs[1].advice).toContain("traceparent");
    expect(r.handoffs[2].status).toBe("not-reached");
    expect(r.summary).toBe('It stopped after "ORDERS": "WORK" was never reached.');
  });

  it("reports a failing step", async () => {
    await store.putHops(SHOP, [hop(1, "client", "peer:api", 0)], NOW);
    await store.putHops(API, [hop(2, "server", "POST /api/orders/1", 20, { error: true })], NOW);
    const r = await followTrace(view(), process_, TR, NOW);
    expect(r.steps[1].status).toBe("failed");
    expect(r.summary).toBe('It failed at "ORDERS" (a span ended with an error).');
  });

  it("uses nothing from a repository the viewer cannot read, and says part may be hidden", async () => {
    await store.putHops(SHOP, [hop(1, "client", "peer:api", 0)], NOW);
    await store.putHops(API, [hop(2, "server", "POST /api/orders/1", 20, { parent: "0000000000000001" }), hop(3, "producer", "queue:jobs", 30)], NOW);
    await store.putHops(VAULT, [hop(5, "server", "POST /api/audit", 230, { parent: "00000000000000aa" })], NOW);
    const r = await followTrace(view([VAULT]), { ...process_, steps: process_.steps.map((s) => (s.id === "audit" ? { ...s, status: "restricted" as const } : s)) }, TR, NOW);
    expect(JSON.stringify(r)).not.toContain("/api/audit");
    expect(r.spans.some((s) => s.repo === VAULT)).toBe(false);
    expect(r.steps.find((s) => s.id === "audit")).toMatchObject({ status: "unchecked", note: "Not visible to you." });
    expect(r.maybeHidden).toBe(false); // every visible span's parent is visible
    await store.putHops(API, [hop(6, "server", "POST /api/orders/2", 40, { parent: "00000000000000bb" })], NOW);
    expect((await followTrace(view([VAULT]), process_, TR, NOW)).maybeHidden).toBe(true);
  });

  it("matches a repository-only step to any span from that repository, and works with no process", async () => {
    await store.putHops(SHOP, [hop(1, "client", "peer:api", 0)], NOW);
    expect((await followTrace(view(), process_, TR, NOW)).steps[0].status).toBe("reached");
    const bare = await followTrace(view(), null, TR, NOW);
    expect(bare.found).toBe(true);
    expect(bare.summary).toContain("showing the spans only");
  });

  it("lets a step that names a route claim its spans over a repository-only step in the same repository", async () => {
    const same: ProcessViewData = { id: "q", name: "Q", steps: [step("any", API), step("orders", API, "POST /api/orders/{id}"), step("other", API, "GET /api/other")], handoffs: [{ from: "any", to: "orders", kind: "http", status: "found", checks: [] }, { from: "orders", to: "other", kind: "http", status: "found", checks: [] }] };
    await store.putHops(API, [hop(1, "server", "POST /api/orders/5", 0)], NOW);
    const r = await followTrace(view(), same, TR, NOW);
    expect(r.steps.map((s) => `${s.id}:${s.status}`)).toEqual(["any:reached", "orders:reached", "other:not-reached"]);
    expect(r.spans[0].step).toBe("orders");
    expect(r.summary).toBe('It stopped after "ORDERS": "OTHER" was never reached.');
  });

  it("matches route templates written the way Next.js, Express and the twin write them", () => {
    const s = step("o", API, "GET /api/orders/{id}");
    for (const op of ["GET /api/orders/[id]", "GET /api/orders/:id", "GET /api/orders/{orderId}", "GET /api/orders/123"]) expect(hopMatchesStep(s, API, hop(1, "server", op, 0))).toBe(true);
    expect(hopMatchesStep(s, API, hop(1, "server", "POST /api/orders/1", 0))).toBe(false);
    expect(hopMatchesStep(s, SHOP, hop(1, "server", "GET /api/orders/1", 0))).toBe(false);
    expect(hopMatchesStep(s, API, hop(1, "client", "GET /api/orders/1", 0))).toBe(false);
  });

  it("lists recent traces from readable repositories only", async () => {
    await store.putHops(SHOP, [hop(1, "client", "peer:api", 0)], NOW);
    await store.putHops(VAULT, [hop(2, "server", "POST /api/audit", 5, { trace: "c".repeat(32), error: true })], NOW);
    const seen = await recentTraces(view([VAULT]), NOW);
    expect(seen.map((t) => t.trace)).toEqual([TR]);
    expect((await recentTraces(view(), NOW)).map((t) => t.trace).sort()).toEqual([TR, "c".repeat(32)]);
  });
});
