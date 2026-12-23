import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createParsers } from "@/lib/ingest/parse";
import { memoryPersist } from "@/lib/persist/memory";
import { applyDecisions, compareShapes, decisionFor, detectBlocks, handoffId, loadProject, pairHandoffs, pathMatches, readFrom, readShapes, type Block, type Comparison, type Shape, type UnknownShape } from "./index";

let parsers: Awaited<ReturnType<typeof createParsers>>;
beforeAll(async () => { parsers = await createParsers(); });
afterAll(() => parsers.dispose());

/** a shape from a TypeScript type declaration */
async function ts(decl: string, name = "T", source?: "inferred"): Promise<Shape> {
  const f = await readShapes({ path: "a.ts", text: decl }, parsers);
  const s = f.shapes.find((x) => x.name === name);
  if (!s) throw new Error(`no ${name}`);
  return source ? { ...s, source } : s;
}
const cmp = async (p: string, c: string): Promise<Comparison> => compareShapes(await ts(`${p}`, "P"), await ts(`${c}`, "C"));
const kinds = (x: Comparison) => x.diffs.map((d) => `${d.kind}:${d.path}`);

describe("match and compatible", () => {
  it("is a match when both sides are the same fields and types, in any order", async () => {
    const r = await cmp("type P = { id: string; qty: number; tags: string[] }", "type C = { tags: string[]; id: string; qty: number }");
    expect(r).toMatchObject({ verdict: "match", diffs: [], reasons: [], trust: "declared" });
  });
  it("is compatible when the producer sends more than the consumer uses, or the consumer accepts more", async () => {
    const more = await cmp("type P = { id: string; extra: boolean }", "type C = { id: string }");
    expect(more.verdict).toBe("compatible");
    expect(kinds(more)).toEqual(["extra:$.extra"]);
    const opt = await cmp("type P = { id: string }", "type C = { id: string; note?: string }");
    expect(opt.verdict).toBe("compatible");
    expect(kinds(opt)).toEqual(["unused:$.note"]);
  });
  it("accepts a narrower producer: a literal in an enum, an enum in a bigger enum, a Date as a string", async () => {
    expect((await cmp('type P = { s: "open" }', 'type C = { s: "open" | "closed" }')).verdict).toBe("match");
    expect((await cmp('type P = { s: "a" | "b" }', 'type C = { s: "a" | "b" | "c" }')).verdict).toBe("match");
    expect((await cmp('type P = { s: "a" }', "type C = { s: string }")).verdict).toBe("match");
    expect((await cmp("type P = { at: Date }", "type C = { at: string }")).verdict).toBe("match");
  });
});

describe("mismatch: each kind of difference", () => {
  it("a renamed field is a missing field, with a hint at the new name", async () => {
    const r = await cmp("type P = { orderId: string; qty: number }", "type C = { order_id: string; qty: number }");
    expect(r.verdict).toBe("mismatch");
    expect(r.diffs.find((x) => x.kind === "missing")).toMatchObject({ path: "$.order_id", hint: expect.stringContaining('"orderId"') });
    expect(kinds(r)).toContain("extra:$.orderId");
  });
  it("a changed type", async () => {
    const r = await cmp("type P = { qty: string }", "type C = { qty: number }");
    expect(r.verdict).toBe("mismatch");
    expect(r.diffs[0]).toMatchObject({ kind: "type", path: "$.qty", producer: "string", consumer: "number", note: "string is not number" });
  });
  it("optional on one side, required on the other", async () => {
    const r = await cmp("type P = { id?: string }", "type C = { id: string }");
    expect(r.verdict).toBe("mismatch");
    expect(r.diffs[0]).toMatchObject({ kind: "optional", path: "$.id" });
    expect((await cmp("type P = { id: string }", "type C = { id?: string }")).verdict).toBe("match");
  });
  it("null where the consumer does not accept it, and a wider string where an enum is expected", async () => {
    expect((await cmp("type P = { a: string | null }", "type C = { a: string }")).verdict).toBe("mismatch");
    expect((await cmp("type P = { a: string | null }", "type C = { a: string | null }")).verdict).toBe("match");
    const e = await cmp("type P = { s: string }", 'type C = { s: "a" | "b" }');
    expect(e.verdict).toBe("mismatch");
    const e2 = await cmp('type P = { s: "a" | "z" }', 'type C = { s: "a" | "b" }');
    expect(e2.diffs[0].note).toContain('"z"');
  });
  it("a date the consumer expects as a Date arrives as a string", async () => {
    const r = await cmp("type P = { at: string }", "type C = { at: Date }");
    expect(r.verdict).toBe("mismatch");
    expect(r.diffs[0].note).toContain("JSON carries a date as a string");
  });
  it("object vs list, and different list lengths for tuples", async () => {
    expect((await cmp("type P = { a: string[] }", "type C = { a: { x: string } }")).verdict).toBe("mismatch");
    expect((await cmp("type P = { a: [string, number] }", "type C = { a: [string] }")).verdict).toBe("mismatch");
  });
});

describe("undefined means absent", () => {
  it("a producer field that is `string | undefined` fits an optional consumer field, and not a required one", async () => {
    expect((await cmp("type P = { a: string | undefined }", "type C = { a?: string }")).verdict).toBe("match");
    const r = await cmp("type P = { a: string | undefined }", "type C = { a: string }");
    expect(r.verdict).toBe("mismatch");
    expect(r.diffs[0]).toMatchObject({ kind: "optional", path: "$.a" });
  });
});

describe("nested shapes", () => {
  it("reports the path of a difference deep inside objects and lists", async () => {
    const r = await cmp(
      "type P = { order: { id: string; items: { sku: string; qty: string }[]; buyer: { name: string } } }",
      "type C = { order: { id: string; items: { sku: string; qty: number }[]; buyer: { name: string; email: string } } }",
    );
    expect(r.verdict).toBe("mismatch");
    expect(kinds(r).sort()).toEqual(["missing:$.order.buyer.email", "type:$.order.items[].qty"]);
  });
  it("matches deeply nested identical shapes", async () => {
    const t = "{ a: { b: { c: { d: string[] } } }; list: { x: number }[] }";
    expect((await cmp(`type P = ${t}`, `type C = ${t}`)).verdict).toBe("match");
  });
  it("checks each member of a producer union and finds the consumer union member that fits", async () => {
    expect((await cmp("type P = { r: { ok: true; id: string } | { ok: false; error: string } }", "type C = { r: { ok: true; id: string } | { ok: false; error: string } }")).verdict).toBe("match");
    const r = await cmp("type P = { v: string | number }", "type C = { v: string }");
    expect(r.verdict).toBe("mismatch");
    expect(r.diffs[0].note).toBe("number is not string");
    expect((await cmp("type P = { v: string }", "type C = { v: string | number }")).verdict).toBe("match");
  });
  it("records and arrays of records", async () => {
    expect((await cmp("type P = { m: Record<string, number> }", "type C = { m: Record<string, number> }")).verdict).toBe("match");
    expect((await cmp("type P = { m: Record<string, string> }", "type C = { m: Record<string, number> }")).verdict).toBe("mismatch");
    expect((await cmp("type P = { m: Record<string, number> }", "type C = { m: { a: number } }")).verdict).toBe("unknown");
  });
});

describe("never a match when something is unknown", () => {
  const unk = (reason: string): UnknownShape => ({ unknown: true, reason });
  it("an unreadable side makes it unknown, and says which side and why", async () => {
    const good = await ts("type P = { id: string }", "P");
    const a = compareShapes(unk("The body is read but never typed."), good);
    expect(a).toMatchObject({ verdict: "unknown", diffs: [] });
    expect(a.reasons).toEqual(["Producer: The body is read but never typed."]);
    const b = compareShapes(unk("x"), unk("y"));
    expect(b.reasons).toEqual(["Producer: x", "Consumer: y"]);
  });
  it("a partial side makes identical-looking shapes unknown, not a match", async () => {
    const p = { ...(await ts("type P = { id: string }", "P")), partial: true };
    const r = compareShapes(p, await ts("type C = { id: string }", "C"));
    expect(r.verdict).toBe("unknown");
    expect(r.reasons[0]).toContain("producer's shape could not be read");
    const t = { ...(await ts("type C = { id: string }", "C")), truncated: true };
    expect(compareShapes(await ts("type P = { id: string }", "P"), t).verdict).toBe("unknown");
  });
  it("a type from outside what was read, any, and an unreadable field are unproven", async () => {
    const r1 = await cmp('import type { M } from "./m";\ntype P = { m: M }', "type C = { m: string }");
    expect(r1.verdict).toBe("unknown");
    expect(r1.diffs[0]).toMatchObject({ kind: "unproven", path: "$.m" });
    const r2 = await cmp("type P = { m: any }", "type C = { m: string }");
    expect(r2.verdict).toBe("unknown");
    expect((await cmp("type P = { m: string }", "type C = { m: any }")).verdict).toBe("match");
  });
  it("a missing field is only 'unproven' when the producer's shape is partial, but a wrong type in what was read is still a mismatch", async () => {
    const p = { ...(await ts("type P = { id: string; n: string }", "P")), partial: true };
    const c = await ts("type C = { id: string; n: number; extra: string }", "C");
    const r = compareShapes(p, c);
    expect(r.verdict).toBe("mismatch"); // n: string vs number is certain
    expect(r.diffs.find((x) => x.path === "$.extra")?.kind).toBe("unproven"); // may live in the unread part
  });
  it("flags that a shape was worked out from values", async () => {
    const r = compareShapes(await ts("type P = { id: string }", "P", "inferred"), await ts("type C = { id: string }", "C"));
    expect(r).toMatchObject({ verdict: "match", trust: "inferred" });
  });
  it("gives the same fingerprint for the same difference and a different one when it changes", async () => {
    const a = await cmp("type P = { id: string }", "type C = { id: number }");
    const b = await cmp("type P = { id: string }", "type C = { id: number }");
    const c = await cmp("type P = { id: boolean }", "type C = { id: number }");
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(c.fingerprint);
  });
});

// ------------------------------------------------------------------ pairing real code
async function blocksOf(files: Record<string, string>): Promise<Block[]> {
  const lp = await loadProject(Object.keys(files), readFrom(files), parsers);
  try { return JSON.parse(JSON.stringify(detectBlocks(lp.project))) as Block[]; } finally { lp.dispose(); }
}

describe("pairing producers and consumers", () => {
  it("matches path templates with a placeholder on either side", () => {
    expect(pathMatches("/api/orders/{id}", "/api/orders/{orderId}")).toBe(true);
    expect(pathMatches("/api/orders/{id}", "/api/orders/123")).toBe(true);
    expect(pathMatches("/api/orders/{id}", "/api/orders")).toBe(false);
    expect(pathMatches("/api/a", "/api/b")).toBe(false);
  });

  it("pairs a client call with a route across repos and checks the request and the response", async () => {
    const web = await blocksOf({ "src/client.ts": `
type Created = { id: string; total: string };
export async function place(sku: string) {
  const res = await fetch("/api/orders", { method: "POST", body: JSON.stringify({ sku, qty: 2 }) });
  const out: Created = await res.json();
  return out;
}` });
    const api = await blocksOf({ "app/api/orders/route.ts": `
import { z } from "zod";
const Body = z.object({ sku: z.string(), qty: z.number() });
export async function POST(req: Request) { const b = Body.parse(await req.json()); return Response.json({ id: "o1", total: 12.5 }, { status: 201 }); }` });
    const { handoffs, unmatched } = pairHandoffs([{ repo: "acme/web", blocks: web }, { repo: "acme/api", blocks: api }]);
    expect(unmatched).toEqual([]);
    expect(handoffs).toHaveLength(1);
    const h = handoffs[0];
    expect(h).toMatchObject({ kind: "http", key: "http:POST /api/orders", from: { repo: "acme/web" }, to: { repo: "acme/api" }, review: "unreviewed" });
    const byLabel = Object.fromEntries(h.checks.map((c) => [c.label, c.comparison]));
    // the request: the client sends { sku: string, qty: number } (worked out from values), the route parses exactly that
    expect(byLabel["request body"].verdict).toBe("match");
    expect(byLabel["request body"].trust).toBe("inferred");
    // the response: the route returns total as a number, the client declares it a string
    expect(byLabel["response"].verdict).toBe("mismatch");
    expect(byLabel["response"].diffs[0]).toMatchObject({ kind: "type", path: "$.total", producer: "number", consumer: "string" });
    expect(h.verdict).toBe("mismatch");
  });

  it("pairs a queue producer with its consumer, and reports what nothing consumes or produces", async () => {
    const shop = await blocksOf({ "src/s.ts": `import { send } from "@vercel/queue";\nexport const go = (id: string) => send("orders", { orderId: id, qty: 1 });\nexport const lonely = () => send("nobody", { a: 1 });\nbus.emit("evt.unheard", { a: 1 });` });
    const consumers = {
      "app/api/q/route.ts": `import { handleCallback } from "@vercel/queue";\ntype M = { orderId: string; qty: number };\nexport const POST = handleCallback(async (m: M) => {});`,
      "app/api/q2/route.ts": `import { handleCallback } from "@vercel/queue";\nexport const POST = handleCallback(async (m: { orderId: string; qty: number }) => {});`,
    };
    const triggers = [{ path: "app/api/q/route.ts", topic: "orders" }, { path: "app/api/q2/route.ts", topic: "dead-letter" }];
    const lp2 = await loadProject(Object.keys(consumers), readFrom(consumers), parsers);
    const withTriggers = JSON.parse(JSON.stringify(detectBlocks(lp2.project, { triggers }))) as Block[];
    lp2.dispose();
    const { handoffs, unmatched } = pairHandoffs([{ repo: "acme/shop", blocks: shop }, { repo: "acme/ledger", blocks: withTriggers }]);
    const h = handoffs.find((x) => x.key === "queue:orders")!;
    expect(h).toMatchObject({ kind: "queue", from: { repo: "acme/shop" }, to: { repo: "acme/ledger" } });
    // producer: orderId is a string parameter, qty a number literal; consumer declares the same
    expect(h.checks[0].comparison.verdict).toBe("match");
    const reasons = unmatched.map((u) => u.reason).join("\n");
    expect(reasons).toContain("Nothing in the repositories read consumes nobody");
    expect(reasons).toContain("Nothing in the repositories read consumes evt.unheard");
    expect(reasons).toContain("Nothing in the repositories read sends to dead-letter");
  });

  it("a consumer that cannot be typed gives an unknown handoff, never a match", async () => {
    const p = await blocksOf({ "src/p.ts": `bus.emit("e", { a: 1 });` });
    const c = await blocksOf({ "src/c.ts": `bus.on("e", (x) => { use(x); });` });
    const { handoffs } = pairHandoffs([{ repo: "r/p", blocks: p }, { repo: "r/c", blocks: c }]);
    expect(handoffs[0].verdict).toBe("unknown");
    expect(handoffs[0].checks[0].comparison.reasons[0]).toContain("Consumer:");
  });

  it("only uses the repositories it is given", async () => {
    const p = await blocksOf({ "src/p.ts": `bus.emit("e", { a: 1 });` });
    const { handoffs, unmatched } = pairHandoffs([{ repo: "r/p", blocks: p }]);
    expect(handoffs).toEqual([]);
    expect(unmatched[0].reason).toContain("Nothing in the repositories read consumes e");
  });

  it("falls back to the OpenAPI shape when the route's own response cannot be read", async () => {
    const spec = await readShapes({ path: "o.yaml", text: "openapi: 3.0.0\npaths:\n  /api/x:\n    get:\n      responses:\n        '200': { content: { application/json: { schema: { type: object, required: [n], properties: { n: { type: number } } } } } }\n" }, parsers);
    const lp = await loadProject(["app/api/x/route.ts"], readFrom({ "app/api/x/route.ts": "export async function GET() { return Response.json(await untyped()); }" }), parsers);
    const route = JSON.parse(JSON.stringify(detectBlocks(lp.project, { openapi: spec.shapes }))) as Block[];
    lp.dispose();
    const client = await blocksOf({ "src/c.ts": `type R = { n: number };\nexport const f = () => api.get<R>("/api/x");` });
    const { handoffs } = pairHandoffs([{ repo: "a/c", blocks: client }, { repo: "a/r", blocks: route }]);
    expect(handoffs[0].checks[0].label).toBe("response (from the API document)");
    expect(handoffs[0].checks[0].comparison.verdict).toBe("match");
  });
});

describe("decisions", () => {
  async function one() {
    const p = await blocksOf({ "src/p.ts": `bus.emit("e", { a: "x" });` });
    const c = await blocksOf({ "src/c.ts": `bus.on("e", (x: { a: string }) => {});` });
    return pairHandoffs([{ repo: "r/p", blocks: p }, { repo: "r/c", blocks: c }]).handoffs[0];
  }
  it("a handoff has a stable id that fits the decision store", async () => {
    const h = await one();
    expect(h.id).toMatch(/^shape:event:e\|[a-z0-9]+$/);
    expect(h.id.length).toBeLessThan(120);
    expect(handoffId(h.key, h.from, h.to)).toBe(h.id);
  });
  it("is stored with who and when through the same store as link decisions, and shows as reviewed", async () => {
    const h = await one();
    const store = memoryPersist();
    await store.putLinkDecision("r/home", h.id, decisionFor(h, "confirmed", "ada", 42, "Checked with the team"));
    const decisions = await store.getLinkDecisions("r/home");
    expect(decisions[h.id]).toMatchObject({ status: "confirmed", by: "ada", at: 42, seen: h.fingerprint, label: "Checked with the team" });
    const [r] = applyDecisions([h], decisions);
    expect(r).toMatchObject({ review: "confirmed", decidedBy: "ada", decidedAt: 42 });
    const [rej] = applyDecisions([h], { [h.id]: decisionFor(h, "rejected", "grace", 7) });
    expect(rej.review).toBe("rejected");
  });
  it("becomes stale when the comparison changes after it was confirmed", async () => {
    const h = await one();
    const decisions = { [h.id]: decisionFor(h, "confirmed", "ada", 1) };
    const p = await blocksOf({ "src/p.ts": `bus.emit("e", { a: 5 });` }); // the producer now sends a number
    const c = await blocksOf({ "src/c.ts": `bus.on("e", (x: { a: string }) => {});` });
    const changed = pairHandoffs([{ repo: "r/p", blocks: p }, { repo: "r/c", blocks: c }]).handoffs[0];
    expect(changed.id).toBe(h.id); // same two places, so the same handoff
    expect(changed.verdict).toBe("mismatch");
    const [r] = applyDecisions([changed], decisions);
    expect(r.review).toBe("stale");
    expect(r.note).toContain("changed since");
  });
  it("leaves an undecided handoff unreviewed and ignores decisions for other ids", async () => {
    const h = await one();
    expect(applyDecisions([h], { "shape:other|zz": { status: "confirmed", by: "x", at: 1 } })[0].review).toBe("unreviewed");
  });
});
