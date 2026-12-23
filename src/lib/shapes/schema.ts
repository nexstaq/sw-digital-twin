import { parse } from "yaml";
import { LIMITS, UNKNOWN, prim, splitUndefined, type Field, type Shape, type ShapeFile, type TypeNode } from "./types";

/** JSON Schema / OpenAPI schema objects -> TypeNode. Only local `#/…` references are followed; a remote one is left as a ref. */
type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => !!x && typeof x === "object" && !Array.isArray(x);

interface Ctx { root: Json; partial: boolean; truncated: boolean; nodes: number; stack: string[] }

function resolveRef(ref: string, root: Json): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = root;
  for (const part of ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))) {
    if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function toType(s: unknown, c: Ctx, depth: number): TypeNode {
  if (++c.nodes > LIMITS.nodesPerShape || depth > LIMITS.depth) { c.truncated = true; return UNKNOWN; }
  if (s === true || s === undefined) return prim("any");
  if (!isObj(s)) { c.partial = true; return UNKNOWN; }

  if (typeof s.$ref === "string") {
    const ref = s.$ref;
    if (c.stack.includes(ref)) { c.partial = true; return { k: "ref", name: ref.split("/").pop() ?? ref }; }
    const target = resolveRef(ref, c.root);
    if (target === undefined) { c.partial = true; return { k: "ref", name: ref.split("/").pop() ?? ref }; }
    c.stack.push(ref);
    const t = toType(target, c, depth + 1);
    c.stack.pop();
    return t;
  }
  if (Array.isArray(s.enum)) {
    const v = s.enum.filter((x): x is string | number => typeof x === "string" || typeof x === "number");
    if (v.length === s.enum.length) return { k: "enum", v };
  }
  if ("const" in s && (typeof s.const === "string" || typeof s.const === "number" || typeof s.const === "boolean")) return { k: "literal", v: s.const };
  for (const key of ["oneOf", "anyOf"] as const) {
    const list = s[key];
    if (Array.isArray(list)) return union(list.map((x) => toType(x, c, depth + 1)));
  }
  if (Array.isArray(s.allOf)) {
    const parts = s.allOf.map((x) => toType(x, c, depth + 1));
    if (parts.every((p) => p.k === "object")) return { k: "object", fields: mergeFields(parts as { k: "object"; fields: Field[] }[]) };
    c.partial = true;
    return UNKNOWN;
  }
  let t: TypeNode;
  const type = s.type;
  const types = Array.isArray(type) ? type.filter((x): x is string => typeof x === "string") : typeof type === "string" ? [type] : [];
  if (types.length > 1) t = union(types.map((x) => single(x, s, c, depth)));
  else if (types.length === 1) t = single(types[0], s, c, depth);
  else if (isObj(s.properties)) t = single("object", s, c, depth);
  else if (s.items !== undefined) t = single("array", s, c, depth);
  else t = prim("any"); // no constraint stated: anything goes, and that is what it says
  return s.nullable === true ? union([t, prim("null")]) : t;
}

function single(type: string, s: Json, c: Ctx, depth: number): TypeNode {
  switch (type) {
    case "string": return s.format === "date-time" || s.format === "date" ? prim("date") : prim("string");
    case "integer": case "number": return prim("number");
    case "boolean": return prim("boolean");
    case "null": return prim("null");
    case "array": {
      if (Array.isArray(s.prefixItems)) return { k: "tuple", of: s.prefixItems.map((x) => toType(x, c, depth + 1)) };
      return { k: "array", of: s.items === undefined ? prim("any") : toType(s.items, c, depth + 1) };
    }
    case "object": {
      const props = isObj(s.properties) ? s.properties : {};
      const names = Object.keys(props);
      if (!names.length && (s.additionalProperties === undefined || s.additionalProperties === true || isObj(s.additionalProperties))) {
        return { k: "record", of: isObj(s.additionalProperties) ? toType(s.additionalProperties, c, depth + 1) : prim("any") };
      }
      const required = new Set(Array.isArray(s.required) ? s.required.filter((x): x is string => typeof x === "string") : []);
      if (names.length > LIMITS.fieldsPerObject) c.truncated = true;
      return { k: "object", fields: names.slice(0, LIMITS.fieldsPerObject).map((n) => ({ name: n, type: toType(props[n], c, depth + 1), optional: !required.has(n) })) };
    }
    default: c.partial = true; return UNKNOWN;
  }
}

function union(of: TypeNode[]): TypeNode {
  const flat = of.flatMap((x) => (x.k === "union" ? x.of : [x]));
  return flat.length === 1 ? flat[0] : { k: "union", of: flat };
}
function mergeFields(objs: { fields: Field[] }[]): Field[] {
  const out = new Map<string, Field>();
  for (const o of objs) for (const f of o.fields) out.set(f.name, f);
  return [...out.values()];
}

function build(name: string, schema: unknown, root: Json, source: "openapi" | "jsonschema", path: string): Shape {
  const c: Ctx = { root, partial: false, truncated: false, nodes: 0, stack: [] };
  const t = toType(schema, c, 0);
  // a union with `undefined` cannot occur in JSON Schema, but keep the helper's contract honest
  const { type } = splitUndefined(t);
  return { name, root: type, source, evidence: { path }, confidence: c.partial || c.truncated ? "medium" : "high", ...(c.partial ? { partial: true } : {}), ...(c.truncated ? { truncated: true } : {}) };
}

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];
const JSON_MIME = /^application\/(.+\+)?json\b/;
const jsonSchemaOf = (content: unknown): unknown => {
  if (!isObj(content)) return undefined;
  const key = Object.keys(content).find((k) => JSON_MIME.test(k));
  const m = key ? content[key] : undefined;
  return isObj(m) ? m.schema : undefined;
};

/** an OpenAPI 3 document: every named schema, plus each operation's JSON request body and 2xx response */
export function readOpenApi(path: string, doc: Json): ShapeFile {
  const shapes: Shape[] = [];
  const comps = isObj(doc.components) && isObj(doc.components.schemas) ? doc.components.schemas : {};
  for (const n of Object.keys(comps)) shapes.push(build(n, comps[n], doc, "openapi", path));
  const paths = isObj(doc.paths) ? doc.paths : {};
  for (const p of Object.keys(paths)) {
    const item = paths[p];
    if (!isObj(item)) continue;
    for (const m of METHODS) {
      const op = item[m];
      if (!isObj(op)) continue;
      const label = `${m.toUpperCase()} ${p}`;
      const reqBody = isObj(op.requestBody) ? jsonSchemaOf(op.requestBody.content) : undefined;
      if (reqBody !== undefined) shapes.push(build(`${label} request`, reqBody, doc, "openapi", path));
      const responses = isObj(op.responses) ? op.responses : {};
      for (const code of Object.keys(responses).filter((x) => /^2\d\d$/.test(x))) {
        const r = responses[code];
        const sch = isObj(r) ? jsonSchemaOf(r.content) : undefined;
        if (sch !== undefined) shapes.push(build(`${label} ${code}`, sch, doc, "openapi", path));
      }
    }
  }
  return { shapes: shapes.slice(0, LIMITS.shapesPerFile) };
}

/** a JSON Schema document: the root schema (named by its title or the file) and each `$defs` entry */
export function readJsonSchema(path: string, doc: Json): ShapeFile {
  const base = path.split("/").pop()?.replace(/\.(schema\.)?(json|ya?ml)$/i, "") || "schema";
  const shapes: Shape[] = [];
  const hasRoot = doc.type !== undefined || doc.properties !== undefined || doc.oneOf !== undefined || doc.anyOf !== undefined || doc.allOf !== undefined || doc.enum !== undefined;
  if (hasRoot) shapes.push(build(typeof doc.title === "string" && doc.title ? doc.title : base, doc, doc, "jsonschema", path));
  for (const key of ["$defs", "definitions"] as const) {
    const defs = doc[key];
    if (isObj(defs)) for (const n of Object.keys(defs)) shapes.push(build(n, defs[n], doc, "jsonschema", path));
  }
  return { shapes: shapes.slice(0, LIMITS.shapesPerFile) };
}

/** JSON or YAML text -> shapes, deciding between OpenAPI and plain JSON Schema by what the document says it is */
export function readSchemaText(path: string, text: string): ShapeFile {
  let doc: unknown;
  try { doc = parse(text, { maxAliasCount: 50 }); } catch { return { shapes: [], unreadable: "not valid JSON or YAML" }; }
  if (!isObj(doc)) return { shapes: [], unreadable: "not a schema document" };
  if (typeof doc.openapi === "string" || typeof doc.swagger === "string") return readOpenApi(path, doc);
  if (doc.$schema !== undefined || doc.type !== undefined || doc.properties !== undefined || doc.$defs !== undefined || doc.definitions !== undefined || doc.oneOf !== undefined || doc.anyOf !== undefined) return readJsonSchema(path, doc);
  return { shapes: [], unreadable: "neither an OpenAPI document nor a JSON Schema" };
}
