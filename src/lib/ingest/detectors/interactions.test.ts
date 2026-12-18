import { describe, expect, it } from "vitest";
import { buildGraph, mergeRaw } from "../builder";
import type { DetectorContext } from "../types";
import { interactionsDetector } from "./interactions";

const ctxOf = (files: Record<string, string>): DetectorContext => ({
  repo: "t/r", files: Object.keys(files), read: async (p) => files[p] ?? null,
});
const run = (files: Record<string, string>) => interactionsDetector.detect(ctxOf({ "package.json": "{}", ...files }));
const find = (r: Awaited<ReturnType<typeof run>>, kind: string, to?: RegExp) => r.edges!.find((e) => e.kind === kind && (!to || to.test(e.to) || to.test(e.from)));

describe("outbound HTTP", () => {
  it("links a fetch to a literal host, with file:line evidence and no guess", async () => {
    const r = await run({ "src/pay.ts": "const x = 1;\nawait fetch('https://api.example-pay.io/v1/charge', { method: 'POST' });" });
    const e = find(r, "http", /example-pay/)!;
    expect(e).toMatchObject({ from: "pkg:.", label: "HTTP", evidence: [{ path: "src/pay.ts", lines: "2" }] });
    expect(e.inferred).toBeUndefined();
  });
  it("flags an env-configured address as inferred, with the reason", async () => {
    const r = await run({ "src/a.ts": "const res = await fetch(`${process.env.ORDERS_API_URL}/x`);" });
    const e = find(r, "http", /orders-api-url/)!;
    expect(e).toMatchObject({ inferred: true });
    expect(e.reason).toMatch(/ORDERS_API_URL/);
  });
  it("links a base URL held in a constant when the file makes HTTP calls, flagged as inferred", async () => {
    const r = await run({ "src/gh.ts": "const API = 'https://api.github.com';\nexport const get = (p: string) => fetch(API + p);" });
    expect(find(r, "http", /github/)).toMatchObject({ inferred: true, evidence: [{ path: "src/gh.ts", lines: "1" }] });
  });
  it("does not link a URL constant in a file that makes no HTTP calls, or one inside prose", async () => {
    expect((await run({ "src/links.ts": "export const HOME = 'https://vendor.io';" })).edges).toEqual([]);
    expect((await run({ "src/x.ts": "fetch(u);\nconst msg = `see https://vendor.io/docs`;" })).edges).toEqual([]);
  });
  it("skips build output", async () => {
    expect((await run({ ".next-e2e/server/a.js": "fetch('https://built.io/x')" })).edges).toEqual([]);
  });
  it("ignores localhost, example.com, schema hosts, comments and test files", async () => {
    const r = await run({
      "src/a.ts": "fetch('http://localhost:3000/x');\nfetch('https://example.com/y');\n// fetch('https://real.io/z')\nconst s = 'https://json-schema.org/draft'; fetch(s)",
      "src/a.test.ts": "fetch('https://only-in-tests.io/')",
    });
    expect(r.edges).toEqual([]);
  });
  it("does not treat a plain link in a string as a call", async () => {
    expect((await run({ "src/a.ts": "const docs = 'https://docs.vendor.io/guide';" })).edges).toEqual([]);
  });
});

describe("database reads vs writes", () => {
  it("makes a writes edge from SQL as a clear signal", async () => {
    const r = await run({ "src/db.ts": "import { Pool } from 'pg';\nawait pool.query('INSERT INTO orders VALUES ($1)', [1]);" });
    const e = find(r, "writes")!;
    expect(e).toMatchObject({ from: "pkg:.", to: "ds:postgresql", evidence: [{ path: "src/db.ts", lines: "2" }] });
    expect(e.inferred).toBeUndefined();
  });
  it("flags a method-name-only write as inferred", async () => {
    const r = await run({ "src/db.ts": "import { PrismaClient } from '@prisma/client';\nawait prisma.user.create({ data: {} });" });
    expect(find(r, "writes")).toMatchObject({ inferred: true });
  });
  it("makes nothing for a write-looking call in a file that uses no store", async () => {
    expect((await run({ "src/m.ts": "const m = new Map(); m.delete('a'); items.save(1)" })).edges).toEqual([]);
  });
});

describe("queues", () => {
  const src = "import { Queue, Worker } from 'bullmq';\nconst q = new Queue('emails');\nawait q.add('send', {});\nnew Worker('emails', async () => {});";
  it("finds a producer and a consumer, with the topic when it is a literal", async () => {
    const r = await run({ "src/q.ts": src });
    expect(find(r, "event", /ds:/)).toBeDefined();
    const labels = r.edges!.filter((e) => e.kind === "event").map((e) => e.label);
    expect(labels).toContain("consumes emails");
    expect(labels.some((l) => /^publishes/.test(l!))).toBe(true);
  });
  it("points the consumer edge from the queue to the code, and the producer edge the other way", async () => {
    const r = await run({ "src/q.ts": src });
    expect(r.edges!.find((e) => e.label === "consumes emails")).toMatchObject({ from: "ds:redis-job-queue-bullmq", to: "pkg:." });
    expect(r.edges!.find((e) => /^publishes/.test(e.label ?? ""))).toMatchObject({ from: "pkg:.", to: "ds:redis-job-queue-bullmq", inferred: true });
  });
});

describe("webhooks and sign-in", () => {
  it("links inbound webhook routes from a sender node", async () => {
    const r = await run({ "app/api/webhooks/stripe/route.ts": "export async function POST() {}" });
    expect(find(r, "event", /webhook-senders/)).toMatchObject({ from: "ext:webhook-senders", to: "pkg:.", label: "webhook" });
  });
  it("finds an express-style webhook route by its path", async () => {
    const r = await run({ "src/server.ts": "app.post('/hooks/github-webhook', handler)" });
    expect(find(r, "event", /webhook-senders/)).toBeDefined();
  });
  it("links sign-in providers with an auth edge", async () => {
    const r = await run({ "src/auth.ts": "import { ClerkProvider } from '@clerk/nextjs';" });
    expect(find(r, "auth", /clerk/)).toMatchObject({ label: "sign-in", evidence: [{ path: "src/auth.ts", lines: "1" }] });
  });
});

describe("evidence survives the merge into top-level links", () => {
  it("keeps up to 3 evidence rows, labels, and the inferred flag only while every interaction is a guess", async () => {
    const r = await run({
      "src/a.ts": "import { Pool } from 'pg';\npool.query('INSERT INTO a VALUES (1)')",
      "src/b.ts": "import { Pool } from 'pg';\nawait pool.save(x)",
    });
    const g = buildGraph(mergeRaw([{ nodes: [{ id: "pkg:.", kind: "service", group: "service", label: "app", summary: "", evidence: [{ path: "package.json" }] }, ...r.nodes!], edges: r.edges }]), "t/r");
    const e = g.edges.find((x) => x.kind === "writes")!;
    expect(e.evidence!.length).toBe(2);
    expect(e.label).toBe("writes");
    expect(e.inferred).toBeUndefined(); // the SQL write is a clear signal, so the merged link is clear
    // the exact endpoints are kept, so the Architecture lens can draw the service to the store itself
    expect(e.parts).toEqual([expect.objectContaining({ from: "pkg:.", to: "ds:postgresql", kind: "writes", label: "writes", evidence: expect.any(Array) })]);
    expect(e.parts![0].evidence!.length).toBe(2);
  });
  it("marks a part inferred only while every interaction behind it is a guess", async () => {
    const r = await run({ "src/b.ts": "import { Pool } from 'pg';\nawait pool.save(x)" });
    const g = buildGraph(mergeRaw([{ nodes: [{ id: "pkg:.", kind: "service", group: "service", label: "app", summary: "", evidence: [{ path: "package.json" }] }, ...r.nodes!], edges: r.edges }]), "t/r");
    expect(g.edges.find((x) => x.kind === "writes")!.parts![0]).toMatchObject({ inferred: true });
  });
});
