import { describe, expect, it } from "vitest";
import { GraphSchema } from "@/lib/graph/schemas";
import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import { declaredFlows, deriveFlows, flowsFor, importReach } from "./derive";

const n = (id: string, o: Partial<TwinNode> = {}): TwinNode => ({ id, level: 0, kind: "service", label: id, summary: "", state: "unknown", score: 0.5, spark: [], reasons: [], evidence: [{ path: "." }], criticality: 2, ...o });
const g: TwinGraph = {
  repo: "a/b", deploys: [],
  nodes: [
    n("pkg:.", { label: "shop" }),
    n("route:orders", { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: "POST /api/orders", evidence: [{ path: "app/api/orders/route.ts", lines: "3" }] }),
    n("route:health", { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: "GET /api/health", evidence: [{ path: "app/api/health/route.ts", lines: "1" }] }),
    n("ds:pg", { level: 1, parentId: "cl:data", kind: "datastore", label: "PostgreSQL" }),
    n("ext:ledger", { level: 1, parentId: "cl:external", kind: "external", label: "api.acme-ledger.io" }),
    n("ext:clerk", { level: 1, parentId: "cl:external", kind: "external", label: "Clerk" }),
    n("ext:webhook-senders", { level: 1, parentId: "cl:external", kind: "external", label: "Webhook senders" }),
  ],
  edges: [
    { id: "e0", from: "pkg:.", to: "cl:data", kind: "writes", throughput: 0.4, errorRate: 0, parts: [
      { from: "pkg:.", to: "ds:pg", kind: "writes", label: "writes", evidence: [{ path: "app/api/orders/route.ts", lines: "5" }] },
    ] },
    { id: "e1", from: "pkg:.", to: "cl:external", kind: "http", throughput: 0.4, errorRate: 0, parts: [
      { from: "pkg:.", to: "ext:ledger", kind: "http", label: "HTTP", evidence: [{ path: "app/api/orders/route.ts", lines: "6" }] },
      { from: "pkg:.", to: "ext:clerk", kind: "auth", label: "sign-in", evidence: [{ path: "src/auth.ts", lines: "1" }] },
    ] },
    { id: "e2", from: "cl:external", to: "pkg:.", kind: "event", throughput: 0.4, errorRate: 0, parts: [
      { from: "ext:webhook-senders", to: "pkg:.", kind: "event", label: "webhook", evidence: [{ path: "app/api/hooks/route.ts", lines: "1" }] },
    ] },
  ],
};

describe("deriveFlows", () => {
  const flows = deriveFlows(g);
  it("builds a flow only for a route whose own file shows what it touches", () => {
    expect(flows.map((f) => f.name)).toEqual(["POST /api/orders"]);
  });
  it("orders the steps: the entry, its service, then what it touches (writes before outbound HTTP), all cited", () => {
    const f = flows[0];
    expect(f.steps.map((s) => s.nodeId)).toEqual(["route:orders", "pkg:.", "ds:pg", "ext:ledger"]);
    expect(f.steps.every((s) => s.evidence.length > 0 && s.confidence === "high")).toBe(true);
    expect(f.steps[2]).toMatchObject({ label: "writes", evidence: [{ path: "app/api/orders/route.ts", lines: "5" }] });
  });
  it("does not claim a link from another file for the route (the sign-in is in src/auth.ts)", () => {
    expect(flows[0].steps.map((s) => s.nodeId)).not.toContain("ext:clerk");
  });
  it("skips a route with nothing in its own file, rather than guessing from its service", () => {
    expect(flows.some((f) => f.name.includes("health"))).toBe(false);
  });
  it("derives nothing from a map with no link parts", () => {
    expect(deriveFlows({ ...g, edges: g.edges.map((e) => ({ ...e, parts: undefined, evidence: undefined })) })).toEqual([]);
  });
});

describe("webhook flows", () => {
  it("starts at the sender, enters the service and follows calls made in the webhook's file", () => {
    const hook: TwinGraph = { ...g, edges: [...g.edges, { id: "e3", from: "pkg:.", to: "cl:data", kind: "writes", throughput: 0.3, errorRate: 0, parts: [{ from: "pkg:.", to: "ds:pg", kind: "writes", label: "writes", evidence: [{ path: "app/api/hooks/route.ts", lines: "4" }] }] }] };
    const f = deriveFlows(hook).find((x) => x.trigger === "a webhook call")!;
    expect(f.steps.map((s) => s.nodeId)).toEqual(["ext:webhook-senders", "pkg:.", "ds:pg"]);
  });
});

describe("declaredFlows", () => {
  const yml = `flows:
  - name: An order is placed
    trigger: Browser
    steps: [shop, postgresql, api.acme-ledger.io]
  - name: Broken
    steps: [shop, Nonexistent thing]
`;
  const r = declaredFlows(g, yml);
  it("resolves component names ignoring case, and attaches the evidence of a known link", () => {
    expect(r.flows[0].steps.map((s) => s.nodeId)).toEqual(["pkg:.", "ds:pg", "ext:ledger"]);
    expect(r.flows[0].steps[1]).toMatchObject({ label: "writes", confidence: "high" });
  });
  it("reports a missing link between two steps as low confidence, declared by hand", () => {
    expect(r.flows[0].steps[2]).toMatchObject({ confidence: "low", label: "declared" });
    expect(r.flows[0].problems?.[0]).toMatch(/No link is known between/);
  });
  it("reports unknown names and drops a flow left with fewer than two steps", () => {
    expect(r.errors.join("\n")).toMatch(/No component is called "Nonexistent thing"/);
    expect(r.errors.join("\n")).toMatch(/fewer than two steps/);
    expect(r.flows.map((f) => f.name)).toEqual(["An order is placed"]);
  });
  it("explains bad YAML and a bad shape instead of throwing", () => {
    expect(declaredFlows(g, "flows: [").errors[0]).toMatch(/not valid YAML/);
    expect(declaredFlows(g, "flows: 3").errors[0]).toMatch(/flows/);
  });
});

describe("flowsFor", () => {
  it("lets a declared flow replace a derived one with the same path, and keeps the stored map valid", async () => {
    const yml = "flows:\n  - name: Place an order\n    steps: [POST /api/orders, shop, PostgreSQL]\n";
    const { flows, warnings } = await flowsFor(g, async (p) => (p === ".twin/flows.yml" ? yml : null));
    expect(flows.map((f) => f.name)).toEqual(["Place an order"]);
    expect(warnings).toEqual([]);
    expect(GraphSchema.safeParse({ ...g, flows }).success).toBe(true);
  });
  it("is empty and quiet with no file and no derivable flow", async () => {
    expect(await flowsFor({ ...g, edges: [] }, async () => null)).toEqual({ flows: [], warnings: [] });
  });
});

describe("flows through imported files", () => {
  // a route that only calls a library; the library writes to the database. Another route reaches only a shared hub.
  const files: Record<string, string> = {
    "app/api/pay/route.ts": 'import { charge } from "@/lib/billing";\nexport async function POST() { return charge(); }',
    "src/lib/billing.ts": 'import { db } from "./db";\nexport const charge = () => db.query("insert into x");',
    "src/lib/db.ts": "export const db = {};",
    "app/api/a/route.ts": 'import { hub } from "@/lib/hub";', "app/api/b/route.ts": 'import { hub } from "@/lib/hub";',
    "app/api/c/route.ts": 'import { hub } from "@/lib/hub";', "app/api/d/route.ts": 'import { hub } from "@/lib/hub";',
    "src/lib/hub.ts": "export const hub = 1;",
  };
  const read = async (p: string) => files[p] ?? null;
  const gi: TwinGraph = {
    repo: "a/b", deploys: [],
    nodes: [
      n("pkg:.", { label: "shop" }),
      n("ds:pg", { level: 1, parentId: "cl:data", kind: "datastore", label: "PostgreSQL" }),
      ...["pay", "a", "b", "c", "d"].map((r) => n(`route:${r}`, { level: 1, parentId: "pkg:.", kind: "endpoint", role: "api", label: `POST /api/${r}`, evidence: [{ path: `app/api/${r}/route.ts`, lines: "1" }] })),
    ],
    edges: [{ id: "e0", from: "pkg:.", to: "cl:data", kind: "writes", throughput: 0.4, errorRate: 0, parts: [
      { from: "pkg:.", to: "ds:pg", kind: "writes", label: "writes", evidence: [{ path: "src/lib/billing.ts", lines: "2" }] },
      { from: "pkg:.", to: "ds:pg", kind: "reads", label: "reads", evidence: [{ path: "src/lib/hub.ts", lines: "1" }] },
    ] }],
  };

  it("follows relative and @/ imports, up to two hops", async () => {
    const reach = await importReach(gi, read);
    expect(reach.get("app/api/pay/route.ts")).toEqual(expect.arrayContaining(["src/lib/billing.ts", "src/lib/db.ts"]));
  });
  it("shows a flow through the library as medium confidence, naming the file it came from", async () => {
    const reach = await importReach(gi, read);
    const f = deriveFlows(gi, reach).find((x) => x.name === "POST /api/pay")!;
    const step = f.steps[2];
    expect(step).toMatchObject({ nodeId: "ds:pg", confidence: "medium" });
    expect(step.label).toContain("via src/lib/billing.ts");
    expect(step.evidence[0].path).toBe("src/lib/billing.ts");
  });
  it("ignores a shared file that most routes import: it says nothing about any one flow", async () => {
    const reach = await importReach(gi, read);
    expect(deriveFlows(gi, reach).map((x) => x.name)).toEqual(["POST /api/pay"]);
  });
  it("prefers what the route's own file shows, and does nothing without a reader result", async () => {
    expect(deriveFlows(g, new Map([["app/api/orders/route.ts", ["src/auth.ts"]]])).find((x) => x.name === "POST /api/orders")!.steps.every((x) => x.confidence === "high")).toBe(true);
    expect((await importReach(gi, async () => null)).size).toBe(0);
  });
  it("stays inside the repository: it never follows a package or a path that climbs out", async () => {
    const seen: string[] = [];
    await importReach(gi, async (p) => { seen.push(p); return p === "app/api/pay/route.ts" ? 'import x from "lodash"; import y from "../../../../etc/passwd";' : null; });
    expect(seen.some((p) => p.includes("lodash"))).toBe(false);
    expect(seen.some((p) => p.startsWith("..") || p.startsWith("/"))).toBe(false);
  });
});
