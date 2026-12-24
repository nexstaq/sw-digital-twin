import type { Shape, TypeNode } from "./types";

/**
 * A shape as a JSON Schema (draft 2020-12), so another tool can check data against what was read. Names and types only.
 * What could not be read becomes `{}` (anything) with a description saying so, and the whole schema carries `x-twin-partial: true`:
 * a schema is not a promise that data which passes it is right when part of it is open.
 */
type Schema = Record<string, unknown>;

function node(t: TypeNode, depth: number, open: { n: number }): Schema {
  if (depth > 12) { open.n++; return { description: "nested too deeply to export" }; }
  switch (t.k) {
    case "prim":
      switch (t.t) {
        case "string": return { type: "string" };
        case "number": return { type: "number" };
        case "bigint": return { type: "integer" };
        case "boolean": return { type: "boolean" };
        case "null": return { type: "null" };
        case "date": return { type: "string", format: "date-time" };
        case "undefined": return { not: {} };
        case "any": open.n++; return { description: "declared as any" };
      }
      return {};
    case "literal": return { const: t.v };
    case "enum": return { enum: t.v };
    case "object": {
      const required = t.fields.filter((f) => !f.optional).map((f) => f.name);
      return { type: "object", properties: Object.fromEntries(t.fields.map((f) => [f.name, node(f.type, depth + 1, open)])), ...(required.length ? { required } : {}) };
    }
    case "record": return { type: "object", additionalProperties: node(t.of, depth + 1, open) };
    case "array": return { type: "array", items: node(t.of, depth + 1, open) };
    case "tuple": return { type: "array", prefixItems: t.of.map((x) => node(x, depth + 1, open)), minItems: t.of.length, maxItems: t.of.length };
    case "union": return { anyOf: t.of.filter((x) => !(x.k === "prim" && x.t === "undefined")).map((x) => node(x, depth + 1, open)) };
    case "ref": open.n++; return { description: `the type ${t.name.replace(/^<|\?>$/g, "")} is declared outside what was read` };
    case "unknown": open.n++; return { description: "could not be read" };
  }
}

export function toJsonSchema(shape: Shape, title: string): Schema {
  const open = { n: 0 };
  const body = node(shape.root, 0, open);
  const where = `${shape.evidence.repo ? `${shape.evidence.repo}: ` : ""}${shape.evidence.path}${shape.evidence.lines ? `:${shape.evidence.lines}` : ""}`;
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    description: `Read from ${where} by SW Digital Twin (${shape.source}). Names and types only; extra fields are allowed.`,
    ...body,
    ...(open.n || shape.partial || shape.truncated ? { "x-twin-partial": true } : {}),
  };
}
