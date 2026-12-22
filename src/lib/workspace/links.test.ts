import { describe, expect, it } from "vitest";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { detectLinks } from "./links";
import { parseWorkspace } from "./parse";

const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const graph = (repo: string, host: string, inferred = false): TwinGraph => ({
  repo, deploys: [],
  nodes: [n("pkg:."), n("ext:h", { level: 1, parentId: "cl:external", kind: "external", label: host })],
  edges: [{ id: "e0", from: "pkg:.", to: "cl:external", kind: "http", throughput: 0.4, errorRate: 0, parts: [{ from: "pkg:.", to: "ext:h", kind: "http", label: "HTTP", inferred, evidence: [{ path: "src/client.ts", lines: "12" }] }] }],
});
const ws = parseWorkspace(`name: P
apps:
  - { id: shop, name: Shop, repos: [acme/shop] }
  - { id: ledger, name: Ledger, repos: [acme/ledger], environments: [{ name: production, url: "https://api.acme-ledger.io" }] }
  - { id: crm, name: CRM, repos: [acme/crm], environments: [{ name: production, url: "https://crm.acme.com/app" }] }
`).workspace!;

describe("cross-application links", () => {
  it("finds a call to another application's declared address, citing the file", () => {
    const [l] = detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "api.acme-ledger.io") }]);
    expect(l).toMatchObject({ id: "shop>ledger:http", from: "shop", to: "ledger", sources: ["code"], confidence: "high", inferred: false, status: "detected" });
    expect(l.evidence[0]).toMatchObject({ repo: "acme/shop", path: "src/client.ts", lines: "12", note: "calls api.acme-ledger.io" });
  });
  it("matches a subdomain of the address, but not a lookalike", () => {
    expect(detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "eu.api.acme-ledger.io") }])).toHaveLength(1);
    expect(detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "evilapi.acme-ledger.io.attacker.com") }])).toHaveLength(0);
    expect(detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "notacme-ledger.io") }])).toHaveLength(0);
  });
  it("calls a guessed address medium confidence and keeps it marked inferred", () => {
    const [l] = detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "api.acme-ledger.io", true) }]);
    expect(l).toMatchObject({ confidence: "medium", inferred: true });
  });
  it("ignores calls inside one application and calls to the outside world", () => {
    expect(detectLinks(ws, [{ repo: "acme/ledger", graph: graph("acme/ledger", "api.acme-ledger.io") }])).toEqual([]);
    expect(detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "api.stripe.com") }])).toEqual([]);
  });
  it("ignores a repository that is not part of the workspace", () => {
    expect(detectLinks(ws, [{ repo: "someone/else", graph: graph("someone/else", "api.acme-ledger.io") }])).toEqual([]);
  });
  it("adds what traces show: a runtime-only link, and a code link confirmed by runtime", () => {
    const observed = [{ service: "shop-web", kind: "peer" as const, target: "api.acme-ledger.io", requests: 240, errors: 0, lastTs: 1000 }];
    const [runtimeOnly] = detectLinks(ws, [{ repo: "acme/shop", observed }]);
    expect(runtimeOnly).toMatchObject({ sources: ["runtime"], calls: 240, lastSeen: 1000 });
    expect(runtimeOnly.evidence[0].note).toContain("shop-web called api.acme-ledger.io");
    const [both] = detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "api.acme-ledger.io"), observed }]);
    expect(both.sources).toEqual(["code", "runtime"]);
    expect(both.evidence.length).toBe(2);
  });
  it("lists what a person declared, as declared, and never lets a rejection hide it", () => {
    const w = parseWorkspace(`name: P
apps:
  - { id: a, name: A, repos: [o/a] }
  - { id: b, name: B, repos: [o/b] }
links:
  - { from: a, to: b, label: "sends telemetry" }
`).workspace!;
    const [l] = detectLinks(w, [], { "a>b:http": { status: "rejected", by: "ada", at: 1 } });
    expect(l).toMatchObject({ status: "declared", label: "sends telemetry", sources: ["declared"] });
  });
  it("applies a person's decision and stamps who made it, including an edited label", () => {
    const d = { "shop>ledger:http": { status: "confirmed" as const, label: "Posts invoices", by: "ada", at: 42 } };
    const [l] = detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "api.acme-ledger.io") }], d);
    expect(l).toMatchObject({ status: "confirmed", decidedBy: "ada", decidedAt: 42, label: "Posts invoices", edited: true });
    const [r] = detectLinks(ws, [{ repo: "acme/shop", graph: graph("acme/shop", "api.acme-ledger.io") }], { "shop>ledger:http": { status: "rejected", by: "grace", at: 7 } });
    expect(r).toMatchObject({ status: "rejected", decidedBy: "grace" });
  });
  it("keeps at most six pieces of evidence", () => {
    const g = graph("acme/shop", "api.acme-ledger.io");
    g.edges[0].parts = Array.from({ length: 10 }, (_, i) => ({ from: "pkg:.", to: "ext:h", kind: "http" as const, evidence: [{ path: `src/f${i}.ts`, lines: "1" }] }));
    expect(detectLinks(ws, [{ repo: "acme/shop", graph: g }])[0].evidence).toHaveLength(6);
  });
});

describe("older stored maps", () => {
  it("still work when the stored workspace predates declared links", () => {
    const old = { ...ws } as Partial<typeof ws>;
    delete old.links;
    expect(detectLinks(old as typeof ws, [])).toEqual([]);
  });
});

describe("declared links in the workspace file", () => {
  it("rejects a link to an application that is not declared, and a link to itself", () => {
    const base = "name: P\napps:\n  - { id: a, name: A, repos: [o/a] }\n";
    expect(parseWorkspace(`${base}links:\n  - { from: a, to: zzz }\n`).errors[0]).toContain("not declared");
    expect(parseWorkspace(`${base}links:\n  - { from: a, to: a }\n`).errors[0]).toContain("to itself");
  });
  it("is optional, so a workspace written before links existed still parses", () => {
    expect(parseWorkspace("name: P\napps:\n  - { id: a, name: A, repos: [o/a] }\n").workspace?.links).toEqual([]);
  });
});
