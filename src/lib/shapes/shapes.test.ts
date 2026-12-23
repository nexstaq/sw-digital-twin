import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createParsers } from "@/lib/ingest/parse";
import { LIMITS, describeType, fieldsOf, findShape, isUnknown, readShapes, type Shape } from "./index";

let parsers: Awaited<ReturnType<typeof createParsers>>;
beforeAll(async () => { parsers = await createParsers(); });
afterAll(() => parsers.dispose());

const read = (path: string, text: string) => readShapes({ path, text }, parsers);
async function one(path: string, text: string, name: string): Promise<Shape> {
  const r = findShape(await read(path, text), name);
  if (isUnknown(r)) throw new Error(r.reason);
  return r;
}
const d = (s: Shape) => describeType(s.root);

describe("TypeScript types", () => {
  it("reads an interface: names, types, optional fields, nesting, arrays and unions", async () => {
    const s = await one("src/types.ts", `
export interface Order {
  id: string;
  qty: number;
  note?: string;
  paid: boolean | null;
  tags: string[];
  items: Array<{ sku: string; price: number }>;
  status: "open" | "closed";
  placedAt: Date;
}`, "Order");
    expect(s).toMatchObject({ source: "ts", confidence: "high", evidence: { path: "src/types.ts", lines: "2-11" } });
    expect(s.partial).toBeUndefined();
    expect(d(s)).toBe('{ id: string; qty: number; note?: string; paid: boolean | null; tags: string[]; items: { sku: string; price: number }[]; status: "open" | "closed"; placedAt: date }');
    expect(fieldsOf(s)!.find((f) => f.name === "note")!.optional).toBe(true);
  });
  it("reads a type alias, `T | undefined` as optional, an index signature and Record", async () => {
    const f = await read("a.ts", `
type A = { id: string; x: number | undefined; meta: Record<string, number> };
type B = { [key: string]: boolean };`);
    expect(d(f.shapes[0])).toBe("{ id: string; x?: number; meta: Record<string, number> }");
    expect(d(f.shapes[1])).toBe("Record<string, boolean>");
  });
  it("follows names, extends, intersections, Partial, Pick, Omit and Promise within the file", async () => {
    const f = await read("a.ts", `
interface Base { id: string; created: Date }
interface User extends Base { name: string }
type Draft = Partial<User>;
type Slim = Pick<User, "id" | "name">;
type NoDate = Omit<User, "created">;
type Both = Base & { extra: boolean };
type Reply = Promise<User[]>;`);
    const by = Object.fromEntries(f.shapes.map((s) => [s.name, s]));
    expect(d(by.User)).toBe("{ id: string; created: date; name: string }");
    expect(d(by.Draft)).toBe("{ id?: string; created?: date; name?: string }");
    expect(d(by.Slim)).toBe("{ id: string; name: string }");
    expect(d(by.NoDate)).toBe("{ id: string; name: string }");
    expect(d(by.Both)).toBe("{ id: string; created: date; extra: boolean }");
    expect(d(by.Reply)).toBe("{ id: string; created: date; name: string }[]");
    for (const s of f.shapes) expect(s.partial).toBeUndefined();
  });
  it("says so when a type comes from another file: a ref, partial, medium confidence", async () => {
    const s = await one("a.ts", `import type { Money } from "./money";\nexport type Price = { amount: Money; ok: boolean };`, "Price");
    expect(d(s)).toBe("{ amount: <Money?>; ok: boolean }");
    expect(s).toMatchObject({ partial: true, confidence: "medium" });
  });
  it("does not loop on circular types", async () => {
    const s = await one("a.ts", `interface Node { value: number; next: Node | null }\ninterface A { b: B }\ninterface B { a: A }`, "Node");
    expect(s.partial).toBe(true);
    expect(d(s)).toContain("<Node?>");
    expect((await read("a.ts", `interface A { b: B }\ninterface B { a: A }`)).shapes).toHaveLength(2);
  });
  it("marks methods and mapped types as partial rather than inventing fields", async () => {
    const s = await one("a.ts", `interface Svc { id: string; run(): void }`, "Svc");
    expect(d(s)).toBe("{ id: string }");
    expect(s.partial).toBe(true);
  });
  it("reads .tsx and .js files too", async () => {
    expect((await read("a.tsx", "export type P = { a: string };")).shapes[0].name).toBe("P");
    expect(d((await read("a.js", "export const S = z.object({ a: z.string() });")).shapes[0])).toBe("{ a: string }");
  });
});

describe("zod", () => {
  it("reads an object with primitives, optional, nullable, default, enums, literals, arrays, unions and nesting", async () => {
    const s = await one("src/schema.ts", `
import { z } from "zod";
export const OrderSchema = z.object({
  id: z.string().uuid(),
  qty: z.number().int().min(1),
  note: z.string().optional(),
  coupon: z.string().nullable(),
  tier: z.enum(["free", "pro"]).default("free"),
  kind: z.literal("order"),
  tags: z.array(z.string()),
  at: z.coerce.date(),
  addr: z.object({ city: z.string(), zip: z.string().nullish() }),
  v: z.union([z.string(), z.number()]),
  anyData: z.any(),
});`, "OrderSchema");
    expect(s).toMatchObject({ source: "zod", confidence: "high" });
    expect(s.partial).toBeUndefined();
    expect(d(s)).toBe('{ id: string; qty: number; note?: string; coupon: string | null; tier?: "free" | "pro"; kind: "order"; tags: string[]; at: date; addr: { city: string; zip?: string | null }; v: string | number; anyData: any }');
  });
  it("resolves schemas used inside other schemas, spreads of .shape, extend, merge, pick, omit, partial", async () => {
    const f = await read("a.ts", `
const Base = z.object({ id: z.string(), name: z.string() });
const A = Base.extend({ age: z.number() });
const B = z.object({ ...Base.shape, extra: z.boolean() });
const C = Base.pick({ id: true });
const D = Base.omit({ id: true });
const E = Base.partial();
const F = z.object({ inner: Base });
const G = A.merge(z.object({ more: z.string() }));`);
    const by = Object.fromEntries(f.shapes.map((s) => [s.name, d(s)]));
    expect(by.A).toBe("{ id: string; name: string; age: number }");
    expect(by.B).toBe("{ id: string; name: string; extra: boolean }");
    expect(by.C).toBe("{ id: string }");
    expect(by.D).toBe("{ name: string }");
    expect(by.E).toBe("{ id?: string; name?: string }");
    expect(by.F).toBe("{ inner: { id: string; name: string } }");
    expect(by.G).toBe("{ id: string; name: string; age: number; more: string }");
    expect(f.shapes.every((s) => !s.partial)).toBe(true);
  });
  it("reads z.infer aliases as the schema they come from", async () => {
    const f = await read("a.ts", `const S = z.object({ a: z.string() });\nexport type S2 = z.infer<typeof S>;`);
    expect(d(f.shapes.find((s) => s.name === "S2")!)).toBe("{ a: string }");
    expect(f.shapes.find((s) => s.name === "S2")!.source).toBe("ts");
  });
  it("marks a transform, a lazy schema and a schema from elsewhere as partial", async () => {
    const t = await one("a.ts", `const S = z.object({ n: z.string().transform((x) => x.length) });`, "S");
    expect(t.partial).toBe(true);
    const l = await one("a.ts", `const S = z.object({ child: z.lazy(() => S) });`, "S");
    expect(l.partial).toBe(true);
    const r = await one("a.ts", `const S = z.object({ other: OtherSchema });`, "S");
    expect(d(r)).toBe("{ other: <OtherSchema?> }");
    expect(r.partial).toBe(true);
  });
  it("is not stopped by a long modifier chain, and follows z.enum of a constant array in the file", async () => {
    const s = await one("a.ts", `const KINDS = ["http", "queue"] as const;\nconst S = z.object({ k: z.enum(KINDS).default("http"), n: z.string().min(1).max(9).trim().refine((x) => x).regex(/a/).toLowerCase() });`, "S");
    expect(d(s)).toBe('{ k?: "http" | "queue"; n: string }');
    expect(s.partial).toBeUndefined();
    expect(s.truncated).toBeUndefined();
  });
  it("is not fooled by a non-zod call that looks similar", async () => {
    expect((await read("a.ts", `const S = yup.object({ a: yup.string() });`)).shapes).toEqual([]);
  });
});

describe("OpenAPI", () => {
  const spec = `
openapi: 3.0.3
paths:
  /orders:
    post:
      requestBody:
        content: { application/json: { schema: { $ref: "#/components/schemas/NewOrder" } } }
      responses:
        "201": { content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } }
        "400": { content: { application/json: { schema: { type: object, properties: { error: { type: string } } } } } }
components:
  schemas:
    NewOrder:
      type: object
      required: [sku]
      properties: { sku: { type: string }, qty: { type: integer } }
    Order:
      type: object
      required: [id, status]
      properties:
        id: { type: string, format: uuid }
        status: { type: string, enum: [open, closed] }
        total: { type: number, nullable: true }
        placed: { type: string, format: date-time }
        lines: { type: array, items: { $ref: "#/components/schemas/NewOrder" } }
`;
  it("reads named schemas, and each operation's JSON request and 2xx response (not 4xx)", async () => {
    const f = await read("openapi.yaml", spec);
    expect(f.shapes.map((s) => s.name).sort()).toEqual(["NewOrder", "Order", "POST /orders 201", "POST /orders request"]);
    const order = f.shapes.find((s) => s.name === "Order")!;
    expect(order).toMatchObject({ source: "openapi", confidence: "high" });
    expect(d(order)).toBe('{ id: string; status: "open" | "closed"; total?: number | null; placed?: date; lines?: { sku: string; qty?: number }[] }');
    expect(d(f.shapes.find((s) => s.name === "POST /orders 201")!)).toBe(d(order));
  });
  it("reads the same document as JSON", async () => {
    const f = await read("openapi.json", JSON.stringify({ openapi: "3.1.0", components: { schemas: { P: { type: "object", properties: { a: { type: ["string", "null"] } }, required: ["a"] } } } }));
    expect(d(f.shapes[0])).toBe("{ a: string | null }");
  });
  it("leaves a remote reference and a circular reference as partial refs", async () => {
    const f = await read("o.json", JSON.stringify({ openapi: "3.0.0", components: { schemas: {
      Remote: { type: "object", properties: { x: { $ref: "https://example.com/x.json" } } },
      Tree: { type: "object", properties: { kids: { type: "array", items: { $ref: "#/components/schemas/Tree" } } } },
    } } }));
    expect(f.shapes.every((s) => s.partial && s.confidence === "medium")).toBe(true);
  });
});

describe("JSON Schema", () => {
  it("reads the root (named by title) and $defs, with required and allOf", async () => {
    const f = await read("schemas/event.schema.json", JSON.stringify({
      $schema: "https://json-schema.org/draft/2020-12/schema", title: "OrderPlaced", type: "object", required: ["id"],
      properties: { id: { type: "string" }, who: { $ref: "#/$defs/Who" } },
      $defs: { Who: { allOf: [{ type: "object", properties: { name: { type: "string" } }, required: ["name"] }, { type: "object", properties: { age: { type: "integer" } } }] } },
    }));
    expect(f.shapes.map((s) => s.name)).toEqual(["OrderPlaced", "Who"]);
    expect(d(f.shapes[0])).toBe("{ id: string; who?: { name: string; age?: number } }");
    expect(f.shapes[0].source).toBe("jsonschema");
  });
  it("names an untitled root after the file", async () => {
    expect((await read("schemas/order.schema.json", '{"type":"object","properties":{}}')).shapes[0].name).toBe("order");
  });
});

describe("what cannot be read", () => {
  it("says so for unsupported types, broken input and unrelated JSON", async () => {
    expect((await read("a.py", "x = 1")).unreadable).toContain("not a file type");
    expect((await read("a.json", "{ nope")).unreadable).toContain("not valid");
    expect((await read("package.json", '{"name":"x","version":"1"}')).unreadable).toContain("neither");
    expect((await read("a.yaml", "- 1\n- 2")).unreadable).toContain("not a schema");
  });
  it("returns an unknown with its reason, never a guess, when a shape is not there", async () => {
    const f = await read("a.ts", "export type A = { a: string };");
    expect(findShape(f, "Missing", "a.ts")).toEqual({ unknown: true, reason: 'No shape named "Missing" was found in a.ts.' });
    const bad = await read("a.json", "{ nope");
    expect(findShape(bad, "X", "a.json")).toMatchObject({ unknown: true });
  });
  it("stamps the repository on evidence when given", async () => {
    const f = await readShapes({ repo: "acme/shop", path: "a.ts", text: "type A = { a: string }" }, parsers);
    expect(f.shapes[0].evidence).toEqual({ repo: "acme/shop", path: "a.ts", lines: "1" });
  });
  it("copes with syntax errors without throwing", async () => {
    const f = await read("a.ts", "interface { broken ;;; type X = {{{{");
    expect(Array.isArray(f.shapes)).toBe(true);
  });
});

describe("hostile input", () => {
  it("refuses an oversized file", async () => {
    const f = await read("big.ts", `type A = { a: string };\n${"//".padEnd(LIMITS.fileChars)}`);
    expect(f.unreadable).toContain("larger than");
  });
  it("cuts off deeply nested types and marks them truncated", async () => {
    const deep = "{ a: ".repeat(30) + "string" + " }".repeat(30);
    const s = await one("a.ts", `type D = ${deep};`, "D");
    expect(s.truncated).toBe(true);
    expect(s.confidence).toBe("medium");
  });
  it("caps the fields of one object", async () => {
    const fields = Array.from({ length: LIMITS.fieldsPerObject + 50 }, (_, i) => `f${i}: string`).join("; ");
    const s = await one("a.ts", `type Wide = { ${fields} };`, "Wide");
    expect(fieldsOf(s)).toHaveLength(LIMITS.fieldsPerObject);
    expect(s.truncated).toBe(true);
  });
  it("survives an absurdly long modifier chain", async () => {
    const f = await read("a.ts", `const S = z.object({ a: z.string()${".min(1)".repeat(8000)} });`);
    expect(f.unreadable ?? "").toBe("");
    expect(f.shapes[0].truncated).toBe(true);
  });
  it("survives a circular and a huge JSON Schema", async () => {
    const schema = { type: "object", properties: { self: { $ref: "#" } } };
    const f = await read("loop.schema.json", JSON.stringify(schema));
    expect(f.shapes[0].partial).toBe(true);
    const wide = { type: "object", properties: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`p${i}`, { type: "string" }])) };
    const w = await read("wide.schema.json", JSON.stringify(wide));
    expect(fieldsOf(w.shapes[0])).toHaveLength(LIMITS.fieldsPerObject);
    expect(w.shapes[0].truncated).toBe(true);
  });
  it("survives a YAML alias bomb", async () => {
    const bomb = "a: &a [x,x,x,x,x,x,x,x,x]\n" + Array.from({ length: 12 }, (_, i) => `${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(9).fill(`*${String.fromCharCode(97 + i)}`).join(",")}]`).join("\n");
    const f = await read("bomb.yaml", `openapi: 3.0.0\n${bomb}`);
    expect(f.unreadable ?? "").toMatch(/not valid|^$/);
  });
});
