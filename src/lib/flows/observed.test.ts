import { describe, expect, it } from "vitest";
import { edgeBucketsFromTraces, TracesBody } from "@/lib/connectors/otlp";
import type { Flow, TwinGraph, TwinNode } from "@/lib/graph/types";
import { observeFlow, summarize, type ObservedLink } from "./observed";

const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const g: TwinGraph = {
  repo: "acme/shop", deploys: [], edges: [],
  nodes: [
    n("pkg:.", { label: "shop" }),
    n("route", { level: 1, parentId: "pkg:.", kind: "endpoint", label: "POST /api/orders/[id]" }),
    n("ds:pg", { level: 1, kind: "datastore", label: "PostgreSQL" }),
    n("ext:ledger", { level: 1, kind: "external", label: "api.acme-ledger.io" }),
  ],
};
const step = (nodeId: string) => ({ nodeId, evidence: [], confidence: "high" as const });
const flow: Flow = { id: "f", name: "x", trigger: "x", source: "static", steps: ["route", "pkg:.", "ds:pg", "ext:ledger"].map(step) };
const link = (kind: ObservedLink["kind"], target: string, service = "shop"): ObservedLink => ({ service, kind, target, requests: 5, errors: 0, lastTs: 0 });

const span = (attrs: Record<string, string>, o: { kind?: number; err?: boolean } = {}) => ({
  startTimeUnixNano: "1700000000000000000", endTimeUnixNano: "1700000000120000000", kind: o.kind, status: o.err ? { code: 2 } : undefined,
  attributes: Object.entries(attrs).map(([key, v]) => ({ key, value: { stringValue: v } })),
});
const body = (spans: ReturnType<typeof span>[], svc = "shop") => TracesBody.parse({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: svc } }] }, scopeSpans: [{ spans }] }] });

describe("edgeBucketsFromTraces: only the allowlist, only totals", () => {
  const out = edgeBucketsFromTraces(body([
    span({ "db.system": "postgresql", "db.statement": "SELECT * FROM users WHERE email='a@b.c'" }, { kind: 3 }),
    span({ "db.system": "postgresql" }, { kind: 3, err: true }),
    span({ "server.address": "api.acme-ledger.io", "url.full": "https://api.acme-ledger.io/v1?token=SECRET" }, { kind: 3 }),
    span({ "http.route": "/api/orders/:id", "http.request.method": "post", "enduser.id": "user-42" }, { kind: 2 }),
    span({ "http.route": "/ignored" }, { kind: 1 }), // internal span: not a route
  ]));
  it("makes a db link, a peer link and a route link, with counts, errors and latency", () => {
    expect(out.map((b) => b.key).sort()).toEqual(["shop|db|postgresql", "shop|peer|api.acme-ledger.io", "shop|route|POST /api/orders/:id"]);
    const db = out.find((b) => b.key === "shop|db|postgresql")!;
    expect(db).toMatchObject({ source: "otlp-edge", p95Ms: 120 });
    expect(db.requests).toBeCloseTo(2 / 5);
    expect(db.errors).toBeCloseTo(1 / 5);
  });
  it("never keeps a statement, a URL, a token or a user id", () => {
    const all = JSON.stringify(out);
    for (const secret of ["SELECT", "a@b.c", "SECRET", "token", "user-42", "url.full"]) expect(all).not.toContain(secret);
  });
  it("caps the distinct links per batch, so a flood of hosts cannot grow the store", () => {
    const many = edgeBucketsFromTraces(body(Array.from({ length: 500 }, (_, i) => span({ "server.address": `h${i}.example.io` }, { kind: 3 }))));
    expect(many.length).toBe(200);
  });
  it("ignores a span without a service name", () => {
    expect(edgeBucketsFromTraces(TracesBody.parse({ resourceSpans: [{ scopeSpans: [{ spans: [span({ "db.system": "redis" }, { kind: 3 })] }] }] }))).toEqual([]);
  });
});

describe("summarize", () => {
  it("turns rates into counts over the window and drops what is older or malformed", () => {
    const now = 10_000_000;
    const out = summarize([
      { key: "shop|db|postgresql", ts: now - 60_000, requests: 2, errors: 1, p95Ms: 30 },
      { key: "shop|db|postgresql", ts: now - 360_000, requests: 2, p95Ms: 80 },
      { key: "shop|db|postgresql", ts: now - 99_999_999, requests: 9 },
      { key: "garbage", ts: now - 1000, requests: 1 },
    ], now, 3_600_000);
    expect(out).toEqual([{ service: "shop", kind: "db", target: "postgresql", requests: 20, errors: 5, p95Ms: 80, lastTs: now - 60_000 }]);
  });
});

describe("observeFlow", () => {
  it("marks each step by what the telemetry shows, matching routes by template and stores by name", () => {
    const o = observeFlow(flow, g, [link("route", "POST /api/orders/:id"), link("db", "postgresql")]);
    expect(o.states).toEqual(["observed", "observed", "observed", "not-seen"]);
    expect([o.seen, o.total]).toEqual([3, 4]);
  });
  it("sees an external service by its host or its peer name", () => {
    expect(observeFlow(flow, g, [link("peer", "api.acme-ledger.io")]).states[3]).toBe("observed");
    expect(observeFlow(flow, g, [link("peer", "acme-ledger")]).states[3]).toBe("observed");
  });
  it("says unknown, never not-seen, when no telemetry exists at all", () => {
    expect(observeFlow(flow, g, []).states).toEqual(["unknown", "unknown", "unknown", "unknown"]);
  });
  it("does not treat a different route or another database as the step", () => {
    const o = observeFlow(flow, g, [link("route", "GET /api/other"), link("db", "redis")]);
    expect(o.states[0]).toBe("not-seen");
    expect(o.states[2]).toBe("not-seen");
  });
  it("follows an explicit mapping from a telemetry service name to a block", () => {
    const o = observeFlow(flow, g, [link("db", "mysql", "web-frontend")], { "web-frontend": "pkg:." });
    expect(o.states[1]).toBe("observed");
    expect(observeFlow(flow, g, [link("db", "mysql", "web-frontend")]).states[1]).toBe("not-seen");
  });
});
