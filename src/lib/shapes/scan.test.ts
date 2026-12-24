import { describe, expect, it } from "vitest";
import { parseWorkspace } from "@/lib/workspace/parse";
import { readFrom } from "./project";
import { scanContracts } from "./scan";

const FILES: Record<string, string> = {
  "app/api/orders/route.ts": `export async function GET() { return Response.json({ id: "a", n: 1 }); }`,
  "app/api/q/route.ts": `import { handleCallback } from "@vercel/queue";\nexport const POST = handleCallback(async (m: { id: string }) => {});`,
  "src/client.ts": `export const f = () => api.get<{ id: string }>("/api/orders");`,
  "src/client.test.ts": `export const t = () => api.get<{ x: number }>("/api/should-not-be-read");`,
  "node_modules/pkg/index.ts": `export const x = fetch("/api/nope");`,
  "e2e/spec.ts": `export const y = fetch("/api/nope2");`,
  ".next-e2e/server/chunk.js": `export const z = fetch("/api/nope3");`,
  ".vercel/output/f.js": `export const w = fetch("/api/nope4");`,
  "openapi.yaml": "openapi: 3.0.0\npaths:\n  /api/orders:\n    get:\n      responses:\n        '200': { content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } }\n",
  "vercel.json": JSON.stringify({ functions: { "app/api/q/route.ts": { experimentalTriggers: [{ type: "queue/v2beta", topic: "orders" }] } } }),
  ".twin/process.yml": "processes:\n  - id: p\n    name: P\n    steps:\n      - { id: a, name: A, repo: acme/web }\n      - { id: b, name: B, repo: other/x }\n    handoffs:\n      - { from: a, to: b }\n",
};
const ws = parseWorkspace("name: W\napps:\n  - { id: web, name: Web, repos: [acme/web] }\n").workspace!;

describe("scanContracts", () => {
  it("reads routes, calls, queue triggers, OpenAPI and the process file, and skips tests and dependencies", async () => {
    const r = await scanContracts(Object.keys(FILES), readFrom(FILES), ws);
    const keys = r.blocks.map((b) => b.key).sort();
    expect(keys).toEqual(["http:GET /api/orders", "http:GET /api/orders", "queue:orders"]);
    const route = r.blocks.find((b) => b.kind === "http-route")!;
    expect(route.outputs.map((o) => o.label)).toEqual(["200 response", "200 response (documented)"]);
    expect(r.blocks.some((b) => b.path.includes("node_modules") || b.path.includes(".next") || b.path.includes(".vercel") || b.path.includes("e2e") || b.path.includes(".test."))).toBe(false);
    expect(r.processes[0].id).toBe("p");
    expect(r.problems.join("\n")).toContain("other/x, which is not part of this workspace");
  });
  it("is clean on a repository with nothing to read", async () => {
    expect(await scanContracts(["README.md"], readFrom({ "README.md": "# hi" }))).toEqual({ blocks: [], processes: [], problems: [], notes: [] });
  });
  it("reports a bad process file instead of failing, and notes a vercel.ts it cannot read", async () => {
    const files = { "vercel.ts": "export const config = {}", ".twin/process.yml": "processes: [" };
    const r = await scanContracts(Object.keys(files), readFrom(files));
    expect(r.processes).toEqual([]);
    expect(r.problems[0]).toContain("not valid YAML");
    expect(r.notes[0]).toContain("vercel.ts");
  });
  it("puts routes first so the entry cap never costs them", async () => {
    const files: Record<string, string> = { "app/api/a/route.ts": `export async function GET() { return Response.json({ a: 1 }); }` };
    for (let i = 0; i < 450; i++) files[`src/f${String(i).padStart(3, "0")}.ts`] = `export const v${i} = ${i};`;
    const r = await scanContracts(Object.keys(files), readFrom(files));
    expect(r.blocks.map((b) => b.key)).toContain("http:GET /api/a");
    expect(r.notes.join(" ")).toContain("Only the first 400 of");
  });
  it("notes which tracing libraries package.json names, and nothing when there is no readable one", async () => {
    const some = { "package.json": JSON.stringify({ dependencies: { "@vercel/otel": "1", react: "19" }, devDependencies: { "@opentelemetry/api": "1" } }) };
    expect((await scanContracts(Object.keys(some), readFrom(some))).tracing).toEqual({ otel: ["@opentelemetry/api", "@vercel/otel"] });
    const none = { "package.json": JSON.stringify({ dependencies: { react: "19" } }) };
    expect((await scanContracts(Object.keys(none), readFrom(none))).tracing).toEqual({ otel: [] });
    const bad = { "package.json": "{ nope" };
    expect((await scanContracts(Object.keys(bad), readFrom(bad))).tracing).toBeUndefined();
  });
});
