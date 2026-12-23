/**
 * A data shape, as read from code or a schema file. Never a sample of real data: only names and types.
 * Where something cannot be read the reader says so (`unknown`, `partial`, `truncated`) rather than guess, because a guessed
 * shape would let a mismatch pass as a match.
 */
export type Prim = "string" | "number" | "bigint" | "boolean" | "null" | "undefined" | "date" | "any";

export type TypeNode =
  | { k: "prim"; t: Prim }
  | { k: "literal"; v: string | number | boolean }
  | { k: "enum"; v: (string | number)[] }
  | { k: "object"; fields: Field[] }
  | { k: "record"; of: TypeNode }
  | { k: "array"; of: TypeNode }
  | { k: "tuple"; of: TypeNode[] }
  | { k: "union"; of: TypeNode[] }
  /** a named type that could not be followed (another file, a generic, a cycle) */
  | { k: "ref"; name: string }
  | { k: "unknown" };

export interface Field { name: string; type: TypeNode; optional: boolean }

export type ShapeSource = "zod" | "ts" | "openapi" | "jsonschema" | "inferred";

export interface ShapeEvidence { repo?: string; path: string; lines?: string }

export interface Shape {
  name: string;
  root: TypeNode;
  source: ShapeSource;
  evidence: ShapeEvidence;
  /** high: read directly. medium: read, but part of it could not be followed (see `partial`). */
  confidence: "high" | "medium";
  /** some part could not be followed (a type from another file, a transform, a cycle). A comparison must not call this a match. */
  partial?: boolean;
  /** a size or depth limit cut the shape short */
  truncated?: boolean;
}

export interface UnknownShape { unknown: true; reason: string; evidence?: ShapeEvidence }

export interface ShapeFile { shapes: Shape[]; /** the whole file could not be read, and why */ unreadable?: string }

export const LIMITS = { fileChars: 400_000, depth: 8, fieldsPerObject: 200, nodesPerShape: 5_000, shapesPerFile: 200 } as const;

export const prim = (t: Prim): TypeNode => ({ k: "prim", t });
export const UNKNOWN: TypeNode = { k: "unknown" };

/** a readable one-line form, for the screen and for tests */
export function describeType(t: TypeNode, depth = 0): string {
  if (depth > 4) return "…";
  switch (t.k) {
    case "prim": return t.t;
    case "literal": return JSON.stringify(t.v);
    case "enum": return t.v.map((x) => JSON.stringify(x)).join(" | ");
    case "object": return t.fields.length ? `{ ${t.fields.map((f) => `${f.name}${f.optional ? "?" : ""}: ${describeType(f.type, depth + 1)}`).join("; ")} }` : "{}";
    case "record": return `Record<string, ${describeType(t.of, depth + 1)}>`;
    case "array": { const s = describeType(t.of, depth + 1); return t.of.k === "union" ? `(${s})[]` : `${s}[]`; }
    case "tuple": return `[${t.of.map((x) => describeType(x, depth + 1)).join(", ")}]`;
    case "union": return t.of.map((x) => describeType(x, depth + 1)).join(" | ");
    case "ref": return `<${t.name}?>`;
    case "unknown": return "unknown";
  }
}

/** the top-level fields of a shape that is an object, else null */
export const fieldsOf = (s: Shape): Field[] | null => (s.root.k === "object" ? s.root.fields : null);

/** a union with `undefined` in it is an optional field; this splits the two */
export function splitUndefined(t: TypeNode): { type: TypeNode; optional: boolean } {
  if (t.k === "prim" && t.t === "undefined") return { type: UNKNOWN, optional: true };
  if (t.k !== "union") return { type: t, optional: false };
  const rest = t.of.filter((x) => !(x.k === "prim" && x.t === "undefined"));
  if (rest.length === t.of.length) return { type: t, optional: false };
  return { type: rest.length === 1 ? rest[0] : { k: "union", of: rest }, optional: true };
}

export const lineSpan = (n: { startPosition: { row: number }; endPosition: { row: number } }): string => {
  const a = n.startPosition.row + 1, b = n.endPosition.row + 1;
  return a === b ? String(a) : `${a}-${b}`;
};
