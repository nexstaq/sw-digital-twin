import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createParsers } from "@/lib/ingest/parse";
import { describeType, detectBlocks, isUnknown, loadProject, parseUrl, readFrom, readQueueTriggers, routePathOf, type Block, type Contract, type DetectOptions } from "./index";

let parsers: Awaited<ReturnType<typeof createParsers>>;
beforeAll(async () => { parsers = await createParsers(); });
afterAll(() => parsers.dispose());

async function blocksOf(files: Record<string, string>, opts: DetectOptions = {}): Promise<Block[]> {
  const lp = await loadProject(Object.keys(files), readFrom(files), parsers);
  try { return JSON.parse(JSON.stringify(detectBlocks(lp.project, opts))) as Block[]; } finally { lp.dispose(); }
}
const find = (bs: Block[], key: string) => { const b = bs.find((x) => x.key === key); if (!b) throw new Error(`no block ${key}; have ${bs.map((x) => x.key).join(", ")}`); return b; };
const shapeOf = (c: Contract | undefined) => { if (!c) throw new Error("no contract"); if (isUnknown(c.shape)) throw new Error(`unknown: ${c.shape.reason}`); return c.shape; };
const d = (c: Contract | undefined) => describeType(shapeOf(c).root);

describe("route paths", () => {
  it("turns an app-router file into a URL template", () => {
    expect(routePathOf("src/app/api/orders/route.ts")).toBe("/api/orders");
    expect(routePathOf("app/api/orders/[id]/route.ts")).toBe("/api/orders/{id}");
    expect(routePathOf("app/(shop)/cart/[...slug]/route.ts")).toBe("/cart/{...slug}");
    expect(routePathOf("app/route.ts")).toBe("/");
    expect(routePathOf("src/lib/route.ts")).toBeNull();
  });
});

describe("HTTP routes: what they return", () => {
  it("reads the object literal of a JSON response as an inferred shape, per 2xx status, and ignores errors", async () => {
    const bs = await blocksOf({ "app/api/orders/route.ts": `
export async function POST(req: Request) {
  if (!req) return Response.json({ error: "bad" }, { status: 400 });
  const id = "o1";
  return Response.json({ id, total: 12.5, items: [{ sku: "a" }], ok: true }, { status: 201 });
}` });
    const b = find(bs, "http:POST /api/orders");
    expect(b.outputs.map((o) => o.label)).toEqual(["201 response"]);
    expect(d(b.outputs[0])).toBe("{ id: string; total: number; items: { sku: string }[]; ok: boolean }");
    expect(shapeOf(b.outputs[0])).toMatchObject({ source: "inferred", confidence: "medium", evidence: { path: "app/api/orders/route.ts" } });
    expect(shapeOf(b.outputs[0]).partial).toBeUndefined();
  });
  it("treats a field that may be undefined as optional, and drops one that is always undefined", async () => {
    const bs = await blocksOf({ "app/api/o/route.ts": `export async function GET(req: Request) { const flag = req.url.length > 3; return Response.json({ id: "a", note: flag ? "n" : undefined, gone: undefined }); }` });
    expect(d(find(bs, "http:GET /api/o").outputs[0])).toBe("{ id: string; note?: string }");
  });
  it("takes a declared response type over anything guessed", async () => {
    const bs = await blocksOf({ "app/api/me/route.ts": `
type Me = { id: string; name: string };
export async function GET(): Promise<NextResponse<Me>> { return NextResponse.json(await load()); }` });
    const o = find(bs, "http:GET /api/me").outputs;
    expect(o).toHaveLength(1);
    expect(d(o[0])).toBe("{ id: string; name: string }");
    expect(shapeOf(o[0])).toMatchObject({ source: "ts", confidence: "high" });
  });
  it("follows a variable with a declared type, a zod parse, and a typed function return, across files", async () => {
    const bs = await blocksOf({
      "app/api/a/route.ts": `import { OrderSchema, type Order } from "@/lib/schema";\nimport { loadOrder } from "@/lib/db";\nexport async function GET() { const o: Order = await loadOrder(); return Response.json(o); }\nexport async function POST(req: Request) { return Response.json(OrderSchema.parse(await req.json())); }\nexport async function PUT() { return Response.json(await loadOrder()); }`,
      "src/lib/schema.ts": `import { z } from "zod";\nexport const OrderSchema = z.object({ id: z.string(), qty: z.number().int() });\nexport type Order = z.infer<typeof OrderSchema>;`,
      "src/lib/db.ts": `import type { Order } from "./schema";\nexport async function loadOrder(): Promise<Order> { throw new Error("x"); }`,
    });
    for (const m of ["GET", "POST", "PUT"]) {
      const o = find(bs, `http:${m} /api/a`).outputs[0];
      expect(d(o)).toBe("{ id: string; qty: number }");
      expect(shapeOf(o).partial).toBeUndefined();
    }
    expect(shapeOf(find(bs, "http:POST /api/a").outputs[0]).source).toBe("zod");
  });
  it("marks fields it cannot work out as unknown and the shape partial, never as a match", async () => {
    const bs = await blocksOf({ "app/api/x/route.ts": `export async function GET() { const r = await somethingUntyped(); return Response.json({ id: 1, data: r }); }` });
    const s = shapeOf(find(bs, "http:GET /api/x").outputs[0]);
    expect(describeType(s.root)).toBe("{ id: number; data: unknown }");
    expect(s).toMatchObject({ partial: true, confidence: "medium" });
  });
  it("says why when no JSON response can be found", async () => {
    const bs = await blocksOf({ "app/api/s/route.ts": `export async function GET() { return new Response(stream); }` });
    const o = find(bs, "http:GET /api/s").outputs[0];
    expect(isUnknown(o.shape) && o.shape.reason).toContain("No JSON response");
  });
  it("reads `new Response(JSON.stringify(x))` and wrapper-style handlers", async () => {
    const bs = await blocksOf({ "app/api/w/route.ts": `export const GET = withAuth(async (req: Request) => new Response(JSON.stringify({ a: 1 }), { status: 200 }));` });
    const b = find(bs, "http:GET /api/w");
    expect(d(b.outputs[0])).toBe("{ a: number }");
    expect(b.notes[0]).toContain("withAuth");
  });
  it("adds what an OpenAPI document says about the same route, matching {id} and [id]", async () => {
    const { readShapes } = await import("./index");
    const spec = await readShapes({ path: "openapi.yaml", text: "openapi: 3.0.0\npaths:\n  /api/orders/{orderId}:\n    get:\n      responses:\n        '200': { content: { application/json: { schema: { type: object, properties: { id: { type: string } }, required: [id] } } } }\n" }, parsers);
    const bs = await blocksOf({ "app/api/orders/[id]/route.ts": `export async function GET() { return Response.json({ id: "x" }); }` }, { openapi: spec.shapes });
    const o = find(bs, "http:GET /api/orders/{id}").outputs;
    expect(o.map((x) => x.label)).toEqual(["200 response", "200 response (documented)"]);
    expect(shapeOf(o[1]).source).toBe("openapi");
  });
});

describe("HTTP routes: what they expect", () => {
  it("reads a zod parse of the body, a typed variable, a cast, and destructured fields", async () => {
    const bs = await blocksOf({
      "app/api/z/route.ts": `import { S } from "@/s";\nexport async function POST(req: Request) { const body = S.parse(await req.json()); return Response.json({ ok: true }); }`,
      "app/api/v/route.ts": `import { S } from "@/s";\nexport async function POST(req: Request) { const raw = await req.json(); const body = S.safeParse(raw); return Response.json({}); }`,
      "app/api/t/route.ts": `type B = { a: string };\nexport async function POST(req: Request) { const b: B = await req.json(); return Response.json({}); }`,
      "app/api/c/route.ts": `export async function POST(req: Request) { const b = (await req.json()) as { n: number }; return Response.json({}); }`,
      "app/api/d/route.ts": `export async function POST(request: Request) { const { name, age = 3 } = await request.json(); return Response.json({}); }`,
      "src/s.ts": `import { z } from "zod";\nexport const S = z.object({ id: z.string(), tags: z.array(z.string()).optional() });`,
    });
    expect(d(find(bs, "http:POST /api/z").inputs[0])).toBe("{ id: string; tags?: string[] }");
    expect(d(find(bs, "http:POST /api/v").inputs[0])).toBe("{ id: string; tags?: string[] }");
    expect(d(find(bs, "http:POST /api/t").inputs[0])).toBe("{ a: string }");
    expect(d(find(bs, "http:POST /api/c").inputs[0])).toBe("{ n: number }");
    const dd = find(bs, "http:POST /api/d").inputs[0];
    expect(dd.label).toBe("request body (fields read)");
    expect(d(dd)).toBe("{ name: unknown; age?: unknown }");
    expect(shapeOf(dd)).toMatchObject({ partial: true, confidence: "medium" });
  });
  it("is unknown, with the reason, when the body is read but never typed; and has no input when no body is read", async () => {
    const bs = await blocksOf({
      "app/api/u/route.ts": `export async function POST(req: Request) { const b = await req.json(); save(b); return Response.json({}); }`,
      "app/api/g/route.ts": `export async function GET() { return Response.json({}); }`,
    });
    const u = find(bs, "http:POST /api/u").inputs[0];
    expect(isUnknown(u.shape) && u.shape.reason).toContain("nothing says its shape");
    expect(find(bs, "http:GET /api/g").inputs).toEqual([]);
  });
  it("types a body passed straight to a function whose parameter is typed", async () => {
    const bs = await blocksOf({
      "app/api/p/route.ts": `import { create } from "@/svc";\nexport async function POST(req: Request) { const b = await req.json(); await create(b); return Response.json({}); }`,
      "src/svc.ts": `export interface NewThing { name: string; size?: number }\nexport async function create(t: NewThing) {}`,
    });
    expect(d(find(bs, "http:POST /api/p").inputs[0])).toBe("{ name: string; size?: number }");
  });
});

describe("HTTP calls", () => {
  it("reads fetch: method, URL (path and host), the JSON body sent and the type expected back", async () => {
    const bs = await blocksOf({ "src/client.ts": `
type Created = { id: string };
export async function make(orderId: string) {
  const res = await fetch("https://api.acme-ledger.io/v1/orders/" + orderId, { method: "POST", body: JSON.stringify({ sku: "a", qty: 2 }) });
  const data: Created = await res.json();
  return data;
}
export async function make2(orderId: string): Promise<Created> {
  const res = await fetch(\`\${process.env.LEDGER}/v1/orders/\${orderId}\`);
  return res.json();
}` });
    expect(bs).toHaveLength(2);
    const a = bs[0], b = bs[1];
    expect(a.notes[0]).toContain("cannot be matched"); // string concatenation is not a readable URL
    expect(b.key).toBe("http:GET /v1/orders/{orderId}");
    expect(d(b.inputs[0])).toBe("{ id: string }");
    expect(d(a.outputs[0])).toBe("{ sku: string; qty: number }");
    expect(d(a.inputs[0])).toBe("{ id: string }");
  });
  it("reads a literal URL with a host, and a zod parse of the response, through .then()", async () => {
    const bs = await blocksOf({
      "src/c.ts": `import { Reply } from "./s";\nexport const a = () => fetch("https://api.acme-ledger.io/v1/ping?x=1").then((r) => r.json()).then((j) => Reply.parse(j));\nexport async function b() { return Reply.parse(await (await fetch("/api/ping")).json()); }`,
      "src/s.ts": `import { z } from "zod";\nexport const Reply = z.object({ pong: z.boolean() });`,
    });
    const a = find(bs, "http:GET /v1/ping");
    expect(a.host).toBe("api.acme-ledger.io");
    const b = find(bs, "http:GET /api/ping");
    expect(d(b.inputs[0])).toBe("{ pong: boolean }");
    expect(isUnknown(a.inputs[0].shape)).toBe(true); // .then chains: a later parse of `j` is not followed
  });
  it("reads typed client calls: api.post<T>(url, body) and $fetch<T>", async () => {
    const bs = await blocksOf({ "src/c.ts": `type R = { ok: boolean };\nexport const x = () => api.post<R>("/orders", { sku: "a" });\nexport const y = () => $fetch<R>("/health");` });
    const p = find(bs, "http:POST /orders");
    expect(d(p.inputs[0])).toBe("{ ok: boolean }");
    expect(d(p.outputs[0])).toBe("{ sku: string }");
    expect(d(find(bs, "http:GET /health").inputs[0])).toBe("{ ok: boolean }");
  });
  it("is unknown when the response is parsed but never typed", async () => {
    const bs = await blocksOf({ "src/c.ts": `export async function f() { const r = await fetch("/api/x"); const j = await r.json(); return j.value; }` });
    const i = find(bs, "http:GET /api/x").inputs[0];
    expect(isUnknown(i.shape) && i.shape.reason).toContain("nothing says its shape");
  });
  it("parses URLs", () => {
    expect(parseUrl(undefined)).toBeNull();
  });
});

describe("queues and events", () => {
  it("Vercel Queues: send(topic, payload) and a handleCallback route wired by vercel.json", async () => {
    const triggers = readQueueTriggers(JSON.stringify({ functions: { "app/api/queues/process-order/route.ts": { experimentalTriggers: [{ type: "queue/v2beta", topic: "orders" }] } } }));
    expect(triggers).toEqual([{ path: "app/api/queues/process-order/route.ts", topic: "orders" }]);
    const bs = await blocksOf({
      "app/api/orders/route.ts": `import { send } from "@vercel/queue";\nexport async function POST(req: Request) { const body = await req.json(); await send("orders", { orderId: body.id, action: "process" }); return Response.json({}); }`,
      "app/api/queues/process-order/route.ts": `import { handleCallback } from "@vercel/queue";\ntype Msg = { orderId: string; action: "process" | "cancel" };\nexport const POST = handleCallback(async (message: Msg, metadata) => { await go(message); });`,
    }, { triggers });
    const sendB = find(bs, "queue:orders");
    expect(bs.filter((b) => b.key === "queue:orders").map((b) => b.kind).sort()).toEqual(["queue-receive", "queue-send"]);
    const producer = bs.find((b) => b.kind === "queue-send")!, consumer = bs.find((b) => b.kind === "queue-receive")!;
    expect(sendB).toBeTruthy();
    expect(d(producer.outputs[0])).toBe("{ orderId: unknown; action: string }");
    expect(shapeOf(producer.outputs[0]).partial).toBe(true);
    expect(d(consumer.inputs[0])).toBe('{ orderId: string; action: "process" | "cancel" }');
    // the producer is a guess (action is a string, orderId unknown); the consumer is declared. A later step compares them and must say so.
  });
  it("Vercel Queues: a consumer route with no trigger says so, and reads an untyped message through a typed callee", async () => {
    const bs = await blocksOf({
      "app/api/q/route.ts": `import { handleCallback } from "@vercel/queue";\nimport { run } from "@/run";\nexport const POST = handleCallback(async (message) => { await run(message); });`,
      "src/run.ts": `export interface Job { id: string }\nexport async function run(j: Job) {}`,
    });
    const b = bs.find((x) => x.kind === "queue-receive")!;
    expect(b.key).toBe("queue:?app/api/q/route.ts");
    expect(b.notes[0]).toContain("experimentalTriggers");
    expect(d(b.inputs[0])).toBe("{ id: string }");
  });
  it("Vercel Queues: send through a local QueueClient module, with an explicit type argument", async () => {
    const bs = await blocksOf({
      "src/lib/queue.ts": `import { QueueClient } from "@vercel/queue";\nconst queue = new QueueClient({ region: "sfo1" });\nexport const { send, handleCallback } = queue;`,
      "app/x/route.ts": `import { send } from "@/lib/queue";\nexport async function POST() { await send<{ a: string }>("jobs", someValue); return Response.json({}); }`,
    });
    const s = bs.find((b) => b.kind === "queue-send")!;
    expect(s.key).toBe("queue:jobs");
    expect(d(s.outputs[0])).toBe("{ a: string }");
  });
  it("BullMQ: queue.add and new Worker, with Job<T>, a cast of job.data, and a zod parse", async () => {
    const bs = await blocksOf({
      "src/p.ts": `import { Queue } from "bullmq";\nconst q = new Queue("emails");\nexport const go = () => q.add("welcome", { to: "a@b.c", n: 1 });`,
      "src/w1.ts": `import { Worker, Job } from "bullmq";\ntype Mail = { to: string; n: number };\nnew Worker("emails", async (job: Job<Mail>) => { await send(job.data); });`,
      "src/w2.ts": `import { Worker } from "bullmq";\nnew Worker("a", async (job) => { const d = job.data as { x: number }; });\nnew Worker("b", async (job) => { const d = S.parse(job.data); });\nnew Worker("c", async (job) => { use(job.data); });`,
      "src/s.ts": `import { z } from "zod";\nexport const S = z.object({ y: z.string() });`,
    });
    expect(d(find(bs, "queue:emails").outputs[0] ?? bs.find((b) => b.kind === "queue-send")!.outputs[0])).toBe("{ to: string; n: number }");
    const w = (k: string) => bs.find((b) => b.key === k && b.kind === "queue-receive")!;
    expect(d(w("queue:emails").inputs[0])).toBe("{ to: string; n: number }");
    expect(d(w("queue:a").inputs[0])).toBe("{ x: number }");
    expect(isUnknown(w("queue:c").inputs[0].shape)).toBe(true);
  });
  it("Kafka: send({ topic, messages }) and consumer.run({ eachMessage }) with a typed JSON.parse", async () => {
    const bs = await blocksOf({
      "src/prod.ts": `export const f = () => producer.send({ topic: "payments", messages: [{ value: JSON.stringify({ id: "p1", cents: 100 }) }] });`,
      "src/cons.ts": `type Pay = { id: string; cents: number };\nawait consumer.subscribe({ topic: "payments" });\nawait consumer.run({ eachMessage: async ({ message }) => { const p = JSON.parse(message.value!.toString()) as Pay; } });`,
    });
    const p = bs.find((b) => b.kind === "queue-send")!, c = bs.find((b) => b.kind === "queue-receive")!;
    expect([p.key, c.key]).toEqual(["queue:payments", "queue:payments"]);
    expect(d(p.outputs[0])).toBe("{ id: string; cents: number }");
    expect(d(c.inputs[0])).toBe("{ id: string; cents: number }");
  });
  it("SQS: SendMessageCommand with a queue URL, and an SQSEvent handler", async () => {
    const bs = await blocksOf({
      "src/s.ts": `import { SendMessageCommand } from "@aws-sdk/client-sqs";\nexport const m = () => new SendMessageCommand({ QueueUrl: "https://sqs.us-east-1.amazonaws.com/123/orders-q", MessageBody: JSON.stringify({ id: "1" }) });`,
      "src/h.ts": `type M = { id: string };\nexport const handler = async (event: SQSEvent) => { for (const r of event.Records) { const m = JSON.parse(r.body) as M; } };`,
    });
    expect(d(find(bs, "queue:orders-q").outputs[0])).toBe("{ id: string }");
    const h = bs.find((b) => b.kind === "queue-receive")!;
    expect(d(h.inputs[0])).toBe("{ id: string }");
    expect(h.notes[0]).toContain("infrastructure");
  });
  it("EventEmitter: emit and on, matched by name; common non-app events are ignored", async () => {
    const bs = await blocksOf({
      "src/a.ts": `type Placed = { id: string };\nbus.emit("order.placed", { id: "1" });\nbus.on("order.placed", (e: Placed) => {});\nreq.on("data", (c) => {});\nproc.emit("error", new Error("x"));`,
    });
    expect(bs.map((b) => b.key)).toEqual(["event:order.placed", "event:order.placed"]);
    expect(d(bs[0].outputs[0])).toBe("{ id: string }");
    expect(d(bs[1].inputs[0])).toBe("{ id: string }");
  });
  it("a producer whose payload cannot be worked out is unknown with a reason, not omitted", async () => {
    const bs = await blocksOf({ "src/a.ts": `bus.emit("thing", compute());` });
    expect(isUnknown(bs[0].outputs[0].shape)).toBe(true);
    expect(bs[0].kind).toBe("event-emit");
  });
});

describe("safety", () => {
  it("does not read files outside the project through imports", async () => {
    const files = { "app/api/a/route.ts": `import x from "../../../../etc/passwd";\nimport y from "/etc/passwd";\nexport async function GET() { return Response.json({ a: 1 }); }` };
    const reads: string[] = [];
    const lp = await loadProject(Object.keys(files), async (p) => { reads.push(p); return (files as Record<string, string>)[p] ?? null; }, parsers);
    lp.dispose();
    expect(reads.every((r) => !r.startsWith("..") && !r.startsWith("/"))).toBe(true);
  });
  it("stamps the repository on evidence", async () => {
    const bs = await blocksOf({ "app/api/a/route.ts": `export async function GET() { return Response.json({ a: 1 }); }` }, { repo: "acme/shop" });
    expect(shapeOf(bs[0].outputs[0]).evidence.repo).toBe("acme/shop");
  });
  it("copes with a project of broken files", async () => {
    const bs = await blocksOf({ "app/api/a/route.ts": `export async function GET( {{{{ Response.json(` });
    expect(Array.isArray(bs)).toBe(true);
  });
});
