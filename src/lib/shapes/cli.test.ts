import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./cli";
import { fromCompact } from "./proposals";

let root = "", api = "", web = "", webUntyped = "";
async function put(dir: string, files: Record<string, string>) { for (const [f, t] of Object.entries(files)) { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), t); } }
const listing = async (d: string): Promise<string[]> => (await readdir(d, { recursive: true })).sort();

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "shapes-cli-"));
  api = path.join(root, "api"); web = path.join(root, "web"); webUntyped = path.join(root, "web-untyped");
  await put(api, { "app/api/orders/route.ts": `export async function POST(req: Request) {\n  const body = (await req.json()) as { sku: string };\n  return Response.json({ id: body.sku, total: 12.5 }, { status: 201 });\n}\n` });
  await put(web, { "src/client.ts": `type R = { id: string; total: string };\nexport async function place() {\n  const res = await fetch("/api/orders", { method: "POST", body: JSON.stringify({ sku: "a" }) });\n  const r: R = await res.json();\n  return r;\n}\n` });
  await put(webUntyped, { "src/client.ts": `export async function place() {\n  const res = await fetch("/api/orders", { method: "POST", body: JSON.stringify({ sku: "a" }) });\n  const r = await res.json();\n  return { id: r.id, total: r.total };\n}\n` });
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

describe("shapes CLI", () => {
  it("scans one folder: its routes with what they send and expect", async () => {
    const r = await runCli(["scan", api]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("http:POST /api/orders");
    expect(r.out).toContain("sends     201 response: { id: string; total: number }");
    expect(r.out).toContain("expects   request body: { sku: string }");
  });

  it("pairs two folders and shows the field that disagrees, with the sample test", async () => {
    const r = await runCli(["pair", `api=${api}`, `web=${web}`, "--test"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/1 handoffs between api, web: 0 match, 0 compatible, 0 not proven, 1 mismatch/);
    expect(r.out).toContain("MISMATCH   http:POST /api/orders");
    expect(r.out).toContain("$.total  type: number is not string");
    expect(r.out).toContain("sample test: fail");
    expect(r.out).toContain("$.total a number arrives where a string is expected");
  });

  it("exits 1 on a mismatch only when asked, and prints JSON on request", async () => {
    expect((await runCli(["pair", api, web, "--fail-on-mismatch"])).code).toBe(1);
    expect((await runCli(["pair", api, web])).code).toBe(0);
    const j = JSON.parse((await runCli(["pair", api, web, "--json", "--test"])).out);
    expect(j.handoffs[0].verdict).toBe("mismatch");
    expect(j.tests[0].status).toBe("fail");
  });

  it("says plainly when usage is wrong or a folder is missing, and writes nothing into the folders", async () => {
    const before = [await listing(api), await listing(web)];
    expect((await runCli([])).code).toBe(2);
    expect((await runCli(["pair", api])).code).toBe(2);
    expect((await runCli(["scan", api, "--nope"])).err).toContain("Unknown option --nope");
    const gone = await runCli(["scan", path.join(root, "missing")]);
    expect(gone).toMatchObject({ code: 2, err: expect.stringContaining("cannot be read") });
    await runCli(["pair", api, web, "--test", "--json"]);
    expect([await listing(api), await listing(web)]).toEqual(before);
  });

  describe("proposed shapes (the optional model-assisted pass)", () => {
    const file = async (name: string, v: unknown) => { const f = path.join(root, name); await writeFile(f, JSON.stringify(v)); return f; };
    const prop = (o: object = {}) => ({ repo: "web", key: "http:POST /api/orders", part: "response", side: "expected", evidence: { path: "src/client.ts", lines: "1-5" }, shape: { id: "string", total: "string" }, ...o });

    it("an accepted proposal fills an unreadable shape, is labelled inferred, and can show a mismatch", async () => {
      const f = await file("p1.json", [prop()]);
      const r = await runCli(["pair", `api=${api}`, `web=${webUntyped}`, "--proposals", f]);
      expect(r.out).toContain("accepted  web: http:POST /api/orders response (expected)");
      expect(r.out).toContain("(uses an inferred shape)");
      expect(r.out).toContain("(inferred)");
      expect(r.out).toContain("$.total  type: number is not string");
    });
    it("never lets a proposal produce a match: even a correct one stays not proven", async () => {
      const f = await file("p2.json", [prop({ shape: { id: "string", total: "number" } })]);
      const r = await runCli(["pair", `api=${api}`, `web=${webUntyped}`, "--proposals", f, "--json"]);
      const c = JSON.parse(r.out).handoffs[0].checks.find((x: { label: string }) => x.label === "response");
      expect(c.comparison.verdict).toBe("unknown");
      expect(c.comparison.trust).toBe("inferred");
    });
    it("rejects a proposal naming something that is not in the cited lines, a path outside the folder, and one that would override a real reading", async () => {
      const f = await file("p3.json", [
        prop({ shape: { id: "string", price: "number" } }),
        prop({ evidence: { path: "../api/app/api/orders/route.ts", lines: "1-3" } }),
        prop({ repo: "api", part: "201 response", side: "sent", evidence: { path: "app/api/orders/route.ts", lines: "1-4" }, shape: { id: "string", total: "number" } }),
        prop({ shape: { id: "text" } }),
      ]);
      const r = await runCli(["pair", `api=${api}`, `web=${webUntyped}`, "--proposals", f]);
      expect(r.out).toContain("0 accepted");
      expect(r.out).toContain("rejected  http:POST /api/orders response: not found in src/client.ts:1-5: price");
      expect(r.out).toContain("cannot be read inside the repository");
      expect(r.out).toContain("the rules' reading is never overridden");
      expect(r.out).toContain('"text" is not a type');
    });
    it("says when the file is not a list of proposals or not readable", async () => {
      expect((await runCli(["scan", api, "--proposals", await file("p4.json", { nope: 1 })])).out).toContain("not a list of proposals");
      expect((await runCli(["scan", api, "--proposals", path.join(root, "absent.json")])).code).toBe(2);
    });
  });
});

describe("fromCompact", () => {
  it("reads primitives, allowed values, lists, objects and optional fields, and says what it asserts", () => {
    const r = fromCompact({ id: "string", "note?": "string", kind: "'a'|'b'", items: [{ qty: "number" }], at: "date" });
    expect(typeof r).toBe("object");
    if (typeof r === "string") return;
    expect(r.node).toMatchObject({ k: "object", fields: [{ name: "id", optional: false }, { name: "note", optional: true }, { name: "kind", type: { k: "enum", v: ["a", "b"] } }, { name: "items", type: { k: "array" } }, { name: "at", type: { k: "prim", t: "date" } }] });
    expect([...r.claims].sort()).toEqual(["a", "at", "b", "id", "items", "kind", "note", "qty"]);
  });
  it("refuses what is not a type", () => {
    expect(fromCompact("text")).toContain("not a type");
    expect(fromCompact(["a", "b"])).toContain("exactly one");
    expect(fromCompact({ "bad name!": "string" })).toContain("not a field name");
    expect(fromCompact(5)).toContain("expected a type");
    let deep: unknown = "string";
    for (let i = 0; i < 9; i++) deep = [deep];
    expect(fromCompact(deep)).toBe("nested too deeply");
  });
});
