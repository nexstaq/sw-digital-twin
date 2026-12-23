import type { Parser } from "@/lib/ingest/parse";
import { LIMITS, UNKNOWN, lineSpan, prim, splitUndefined, type Field, type Prim, type Shape, type ShapeFile, type TypeNode } from "./types";

type N = ReturnType<Parser["parse"]>["rootNode"];

/** Reads interfaces, type aliases and zod schemas from TypeScript or JavaScript source. Parses only; nothing is run or imported. */
interface Decl { kind: "type" | "zod"; node: N; line: string }
interface Ctx { path: string; decls: Map<string, Decl>; consts: Map<string, (string | number)[]>; partial: boolean; truncated: boolean; nodes: number; stack: string[] }

const unq = (s: string) => s.replace(/^['"`]|['"`]$/g, "");
const PRIMS: Record<string, Prim | "unknown" | "skip"> = { string: "string", number: "number", boolean: "boolean", bigint: "bigint", any: "any", unknown: "unknown", null: "null", undefined: "undefined", void: "undefined", never: "skip", object: "any", symbol: "skip" };

function budget(c: Ctx, depth: number): boolean {
  if (++c.nodes > LIMITS.nodesPerShape || depth > LIMITS.depth) { c.truncated = true; return false; }
  return true;
}
const partialUnknown = (c: Ctx): TypeNode => { c.partial = true; return UNKNOWN; };
const ref = (name: string, c: Ctx): TypeNode => { c.partial = true; return { k: "ref", name }; };

function union(of: TypeNode[]): TypeNode {
  const flat = of.flatMap((x) => (x.k === "union" ? x.of : [x]));
  return flat.length === 1 ? flat[0] : { k: "union", of: flat };
}
const named = (n: N, f: string) => n.childForFieldName(f);

// ------------------------------------------------------------------ TypeScript types
function fieldsFromBody(body: N, c: Ctx, depth: number): TypeNode {
  const fields: Field[] = [];
  let record: TypeNode | null = null;
  for (const m of body.namedChildren) {
    if (m.type === "property_signature") {
      const nameNode = named(m, "name");
      if (!nameNode) continue;
      const ta = named(m, "type");
      const optionalMark = m.children.some((x) => x.type === "?");
      const raw = ta ? tsType(ta, c, depth + 1) : prim("any");
      const s = splitUndefined(raw);
      if (fields.length >= LIMITS.fieldsPerObject) { c.truncated = true; break; }
      fields.push({ name: unq(nameNode.text), type: s.type.k === "unknown" && s.optional ? prim("any") : s.type, optional: optionalMark || s.optional });
    } else if (m.type === "index_signature") {
      const ta = named(m, "type");
      record = ta ? tsType(ta, c, depth + 1) : prim("any");
    } else if (m.type !== "comment") c.partial = true; // a method, a call signature, a mapped type: not data
  }
  return record && !fields.length ? { k: "record", of: record } : { k: "object", fields };
}

function objectFields(t: TypeNode): Field[] | null { return t.k === "object" ? t.fields : null; }
function mapFields(t: TypeNode, f: (x: Field) => Field | null): TypeNode {
  return t.k === "object" ? { k: "object", fields: t.fields.map(f).filter((x): x is Field => !!x) } : t;
}
const keysOf = (n: N | null): string[] | null => {
  if (!n) return null;
  const out: string[] = [];
  const walk = (x: N): boolean => {
    if (x.type === "literal_type" || x.type === "string") { out.push(unq(x.text)); return true; }
    if (x.type === "union_type") return x.namedChildren.every(walk);
    if (x.type === "parenthesized_type") return x.namedChildren.every(walk);
    return false;
  };
  return walk(n) ? out : null;
};

function tsType(n: N, c: Ctx, depth: number): TypeNode {
  if (!budget(c, depth)) return UNKNOWN;
  switch (n.type) {
    case "type_annotation": case "parenthesized_type": case "readonly_type": case "as_const": {
      const inner = n.namedChildren.find((x) => x.type !== "comment");
      return inner ? tsType(inner, c, depth) : partialUnknown(c);
    }
    case "predefined_type": {
      const p = PRIMS[n.text];
      if (!p || p === "skip") return partialUnknown(c);
      return p === "unknown" ? UNKNOWN : prim(p);
    }
    case "literal_type": {
      const t = n.text;
      if (t === "null") return prim("null");
      if (t === "undefined") return prim("undefined");
      if (t === "true") return { k: "literal", v: true };
      if (t === "false") return { k: "literal", v: false };
      if (/^-?\d+(\.\d+)?$/.test(t)) return { k: "literal", v: Number(t) };
      if (/^['"`]/.test(t) && !t.includes("${")) return { k: "literal", v: unq(t) };
      return partialUnknown(c);
    }
    case "object_type": return fieldsFromBody(n, c, depth);
    case "array_type": { const e = n.namedChildren[0]; return { k: "array", of: e ? tsType(e, c, depth + 1) : UNKNOWN }; }
    case "tuple_type": return { k: "tuple", of: n.namedChildren.map((x) => tsType(x, c, depth + 1)) };
    case "union_type": return union(n.namedChildren.map((x) => tsType(x, c, depth + 1)));
    case "intersection_type": {
      const parts = n.namedChildren.map((x) => tsType(x, c, depth + 1));
      const fs = parts.map(objectFields);
      if (fs.every((f) => f)) { const m = new Map<string, Field>(); for (const f of fs as Field[][]) for (const x of f) m.set(x.name, x); return { k: "object", fields: [...m.values()] }; }
      return partialUnknown(c);
    }
    case "type_identifier": return resolveName(n.text, c, depth);
    case "nested_type_identifier": return ref(n.text, c);
    case "generic_type": return genericType(n, c, depth);
    default: return partialUnknown(c);
  }
}

function genericType(n: N, c: Ctx, depth: number): TypeNode {
  const nameNode = named(n, "name") ?? n.namedChildren[0];
  const argsNode = named(n, "type_arguments") ?? n.namedChildren.find((x) => x.type === "type_arguments");
  const args = argsNode ? argsNode.namedChildren.filter((x) => x.type !== "comment") : [];
  const name = nameNode?.text ?? "";
  const m = /^z\.(infer|input|output)$/.exec(name);
  if (m && args[0]) {
    const mm = /^typeof\s+(\w+)$/.exec(args[0].text.trim());
    if (mm) return resolveName(mm[1], c, depth);
    return partialUnknown(c);
  }
  const a = (i: number) => (args[i] ? tsType(args[i], c, depth + 1) : UNKNOWN);
  switch (name) {
    case "Array": case "ReadonlyArray": return { k: "array", of: a(0) };
    case "Promise": case "Readonly": case "Awaited": return a(0);
    case "Record": return { k: "record", of: a(1) };
    case "Partial": return mapFields(a(0), (f) => ({ ...f, optional: true }));
    case "Required": return mapFields(a(0), (f) => ({ ...f, optional: false }));
    case "Pick": case "Omit": {
      const keys = keysOf(args[1] ?? null);
      const base = a(0);
      if (!keys || base.k !== "object") return partialUnknown(c);
      return mapFields(base, (f) => ((name === "Pick") === keys.includes(f.name) ? f : null));
    }
    default: return ref(n.text, c);
  }
}

function resolveName(name: string, c: Ctx, depth: number): TypeNode {
  if (name === "Date") return prim("date");
  const d = c.decls.get(name);
  if (!d) return ref(name, c); // from another file, or a generic parameter
  if (c.stack.includes(name)) return ref(name, c);
  c.stack.push(name);
  try { return d.kind === "zod" ? zodRoot(d.node, c, depth + 1) : declType(d.node, c, depth + 1); } finally { c.stack.pop(); }
}

function declType(d: N, c: Ctx, depth: number): TypeNode {
  if (d.type === "interface_declaration") {
    const body = named(d, "body");
    const own = body ? fieldsFromBody(body, c, depth) : { k: "object" as const, fields: [] };
    const ext = d.namedChildren.find((x) => x.type === "extends_type_clause");
    if (!ext || own.k !== "object") return own;
    const m = new Map<string, Field>();
    for (const e of ext.namedChildren.filter((x) => x.type === "type_identifier" || x.type === "generic_type" || x.type === "nested_type_identifier")) {
      const base = tsType(e, c, depth + 1);
      if (base.k === "object") for (const f of base.fields) m.set(f.name, f); else c.partial = true;
    }
    for (const f of own.fields) m.set(f.name, f);
    return { k: "object", fields: [...m.values()] };
  }
  const v = named(d, "value");
  return v ? tsType(v, c, depth) : partialUnknown(c);
}

// ------------------------------------------------------------------ zod
const STRINGY = new Set(["string", "email", "url", "uuid", "uuidv4", "uuidv7", "guid", "cuid", "cuid2", "ulid", "nanoid", "emoji", "base64", "base64url", "jwt", "ipv4", "ipv6", "cidrv4", "cidrv6", "e164", "httpUrl", "hostname", "templateLiteral"]);
const NUMBERY = new Set(["number", "int", "int32", "uint32", "float32", "float64", "nan", "finite", "safeint"]);
/** modifiers that check a value without changing its type, or only attach metadata */
const NEUTRAL = new Set(["min", "max", "length", "gt", "gte", "lt", "lte", "positive", "negative", "nonnegative", "nonpositive", "int", "multipleOf", "step", "regex", "includes", "startsWith", "endsWith", "trim", "toLowerCase", "toUpperCase", "normalize", "email", "url", "uuid", "datetime", "date", "time", "refine", "superRefine", "check", "describe", "meta", "brand", "readonly", "strict", "strip", "passthrough", "catchall", "nonempty", "finite", "safe", "cuid", "ip", "emoji", "overwrite"]);

interface Z { t: TypeNode; optional: boolean }
/** longest `.a().b().c()` chain followed; a real schema has a handful of links */
const MAX_CHAIN = 200;
const isZ = (s: string) => s === "z" || s === "zod";

/** the root of a zod declaration: `const X = z.object({...})` -> its type (a field being optional at the top has no meaning) */
function zodRoot(declNode: N, c: Ctx, depth: number): TypeNode {
  const v = named(declNode, "value");
  return v ? zodExpr(v, c, depth).t : partialUnknown(c);
}

function zodExpr(n: N, c: Ctx, depth: number): Z {
  if (!budget(c, depth)) return { t: UNKNOWN, optional: false };
  if (n.type === "parenthesized_expression" || n.type === "as_expression" || n.type === "satisfies_expression" || n.type === "non_null_expression") {
    const inner = n.namedChildren.find((x) => x.type !== "comment" && x.type !== "type_annotation");
    return inner ? zodExpr(inner, c, depth) : { t: partialUnknown(c), optional: false };
  }
  if (n.type === "identifier") return zodNamed(n.text, c, depth);
  if (n.type !== "call_expression") return { t: partialUnknown(c), optional: false };

  // Walk down a chain `base.m1().m2().m3()` in a loop (not by recursion, so a hostile chain cannot overflow the stack), then apply the
  // modifiers from the base outwards.
  const mods: { name: string; args: N[] }[] = [];
  let cur: N = n;
  for (;;) {
    const fn = named(cur, "function");
    const argsNode = named(cur, "arguments");
    const args = argsNode ? argsNode.namedChildren.filter((x) => x.type !== "comment") : [];
    if (!fn || fn.type !== "member_expression") return { t: partialUnknown(c), optional: false };
    const obj = named(fn, "object");
    const prop = named(fn, "property")?.text ?? "";
    if (!obj) return { t: partialUnknown(c), optional: false };

    // z.something(...) or z.coerce.something(...) or z.iso.something(...): the base of the chain
    if (isZ(obj.text) || obj.text === "z.coerce" || obj.text === "z.iso" || obj.text === "zod.coerce") {
      let z: Z = { t: zodBase(prop, args, c, depth), optional: false };
      for (let i = mods.length - 1; i >= 0; i--) z = zodModifier(z, mods[i].name, mods[i].args, c, depth);
      return z;
    }
    if (mods.length >= MAX_CHAIN) { c.truncated = true; return { t: UNKNOWN, optional: false }; }
    if (++c.nodes > LIMITS.nodesPerShape) { c.truncated = true; return { t: UNKNOWN, optional: false }; }
    mods.push({ name: prop, args });
    if (obj.type === "call_expression") { cur = obj; continue; }
    // the chain starts from something that is not `z.…`: a schema declared here, or one we cannot follow
    let z = zodExpr(obj, c, depth + 1);
    for (let i = mods.length - 1; i >= 0; i--) z = zodModifier(z, mods[i].name, mods[i].args, c, depth);
    return z;
  }
}

/** a name used as a zod schema: the schema declared in this file, or a reference we cannot follow */
function zodNamed(name: string, c: Ctx, depth: number): Z {
  const d = c.decls.get(name);
  const v = d?.kind === "zod" ? named(d.node, "value") : null;
  if (v && !c.stack.includes(name)) {
    c.stack.push(name);
    try { return zodExpr(v, c, depth + 1); } finally { c.stack.pop(); }
  }
  return { t: ref(name, c), optional: false };
}

function zodBase(name: string, args: N[], c: Ctx, depth: number): TypeNode {
  if (STRINGY.has(name) || name === "datetime" || name === "time" || name === "duration") return prim("string");
  if (NUMBERY.has(name)) return prim("number");
  switch (name) {
    case "boolean": case "stringbool": return prim("boolean");
    case "bigint": return prim("bigint");
    case "date": return prim("date");
    case "null": return prim("null");
    case "undefined": case "void": return prim("undefined");
    case "any": case "custom": return prim("any");
    case "unknown": return UNKNOWN;
    case "literal": {
      const a = args[0];
      if (!a) return partialUnknown(c);
      const t = a.text;
      if (a.type === "string") return { k: "literal", v: unq(t) };
      if (/^-?\d+(\.\d+)?$/.test(t)) return { k: "literal", v: Number(t) };
      if (t === "true" || t === "false") return { k: "literal", v: t === "true" };
      if (t === "null") return prim("null");
      return partialUnknown(c);
    }
    case "enum": {
      const a = args[0];
      if (a?.type === "array" && a.namedChildren.every((x) => x.type === "string" || x.type === "number")) return { k: "enum", v: a.namedChildren.map((x) => (x.type === "number" ? Number(x.text) : unq(x.text))) };
      const vals = a?.type === "identifier" ? c.consts.get(a.text) : undefined; // z.enum(KINDS) with `const KINDS = ["a", "b"] as const` in this file
      return vals ? { k: "enum", v: vals } : partialUnknown(c);
    }
    case "array": return { k: "array", of: args[0] ? zodExpr(args[0], c, depth + 1).t : UNKNOWN };
    case "set": return { k: "array", of: args[0] ? zodExpr(args[0], c, depth + 1).t : UNKNOWN };
    case "record": case "map": return { k: "record", of: args.length ? zodExpr(args[args.length - 1], c, depth + 1).t : UNKNOWN };
    case "tuple": { const a = args[0]; return a?.type === "array" ? { k: "tuple", of: a.namedChildren.map((x) => zodExpr(x, c, depth + 1).t) } : partialUnknown(c); }
    case "union": { const a = args[0]; return a?.type === "array" ? union(a.namedChildren.map((x) => zodExpr(x, c, depth + 1).t)) : partialUnknown(c); }
    case "discriminatedUnion": { const a = args[1]; return a?.type === "array" ? union(a.namedChildren.map((x) => zodExpr(x, c, depth + 1).t)) : partialUnknown(c); }
    case "optional": case "nullable": case "nullish": case "readonly": case "promise": {
      if (!args[0]) return partialUnknown(c);
      const z = zodExpr(args[0], c, depth + 1);
      return zodModifier(z, name, [], c, depth).t;
    }
    case "object": case "strictObject": case "looseObject": return args[0]?.type === "object" ? zodObject(args[0], c, depth) : partialUnknown(c);
    default: return partialUnknown(c); // lazy, nativeEnum, intersection, function, instanceof, preprocess, ...
  }
}

function zodObject(o: N, c: Ctx, depth: number): TypeNode {
  const m = new Map<string, Field>();
  for (const p of o.namedChildren) {
    if (p.type === "pair") {
      const k = named(p, "key"), v = named(p, "value");
      if (!k || !v) { c.partial = true; continue; }
      if (m.size >= LIMITS.fieldsPerObject) { c.truncated = true; break; }
      const z = zodExpr(v, c, depth + 1);
      const s = splitUndefined(z.t);
      m.set(unq(k.text), { name: unq(k.text), type: z.optional && z.t.k === "unknown" ? UNKNOWN : s.type, optional: z.optional || s.optional });
    } else if (p.type === "shorthand_property_identifier") {
      const z = zodNamed(p.text, c, depth + 1);
      m.set(p.text, { name: p.text, type: z.t, optional: z.optional });
    } else if (p.type === "spread_element") {
      // ...Base.shape
      const mm = /^(\w+)\.shape$/.exec(p.namedChildren[0]?.text ?? "");
      const d = mm ? c.decls.get(mm[1]) : undefined;
      if (d?.kind === "zod" && !c.stack.includes(mm![1])) {
        c.stack.push(mm![1]);
        try { const base = zodRoot(d.node, c, depth + 1); if (base.k === "object") for (const f of base.fields) m.set(f.name, f); else c.partial = true; } finally { c.stack.pop(); }
      } else c.partial = true;
    } else if (p.type !== "comment") c.partial = true;
  }
  return { k: "object", fields: [...m.values()] };
}

function zodModifier(z: Z, name: string, args: N[], c: Ctx, depth: number): Z {
  switch (name) {
    case "optional": return { t: z.t, optional: true };
    // a default makes the INPUT optional; for the output it is always there. We keep the conservative reading: optional.
    case "default": case "catch": case "prefault": return { t: z.t, optional: true };
    case "nullable": return { t: union([z.t, prim("null")]), optional: z.optional };
    case "nullish": return { t: union([z.t, prim("null")]), optional: true };
    case "array": return { t: { k: "array", of: z.t }, optional: false };
    case "extend": case "merge": case "safeExtend": {
      const a = args[0];
      if (z.t.k !== "object" || !a) return { t: partialUnknown(c), optional: false };
      const add = name === "merge" ? zodExpr(a, c, depth + 1).t : a.type === "object" ? zodObject(a, c, depth) : null;
      if (!add || add.k !== "object") return { t: partialUnknown(c), optional: false };
      const m = new Map(z.t.fields.map((f) => [f.name, f] as const));
      for (const f of add.fields) m.set(f.name, f);
      return { t: { k: "object", fields: [...m.values()] }, optional: z.optional };
    }
    case "pick": case "omit": {
      const a = args[0];
      const keys = a?.type === "object" ? a.namedChildren.filter((p) => p.type === "pair").map((p) => unq(named(p, "key")?.text ?? "")) : null;
      if (z.t.k !== "object" || !keys) return { t: partialUnknown(c), optional: false };
      return { t: mapFields(z.t, (f) => ((name === "pick") === keys.includes(f.name) ? f : null)), optional: z.optional };
    }
    case "partial": return { t: mapFields(z.t, (f) => ({ ...f, optional: true })), optional: z.optional };
    case "required": return { t: mapFields(z.t, (f) => ({ ...f, optional: false })), optional: z.optional };
    default:
      if (NEUTRAL.has(name)) return z;
      c.partial = true; // transform, pipe, or something we do not know: the type may no longer be what it was
      return z;
  }
}

// ------------------------------------------------------------------ the file
function isZodCall(n: N | null, known: Set<string> = new Set()): boolean {
  let cur: N | null = n;
  for (let i = 0; cur && i < 30; i++) {
    if (cur.type === "parenthesized_expression" || cur.type === "as_expression" || cur.type === "satisfies_expression") { cur = cur.namedChildren[0] ?? null; continue; }
    if (cur.type !== "call_expression") return false;
    const fn = named(cur, "function");
    if (!fn || fn.type !== "member_expression") return false;
    const obj = named(fn, "object");
    if (!obj) return false;
    if (isZ(obj.text) || /^zod?\.(coerce|iso)$/.test(obj.text) || (obj.type === "identifier" && known.has(obj.text))) return true;
    cur = obj;
  }
  return false;
}

/** every interface, type alias and zod schema in one TypeScript/JavaScript file, as shapes */
export function readTs(path: string, root: N): ShapeFile {
  const decls = new Map<string, Decl>();
  const add = (name: string | undefined, d: Decl) => { if (name && !decls.has(name)) decls.set(name, d); };
  const lexicals: N[] = [];
  const consts = new Map<string, (string | number)[]>();
  const visit = (nodes: N[]) => {
    for (const ch of nodes) {
      if (ch.type === "export_statement") { const d = named(ch, "declaration"); if (d) visit([d]); continue; }
      if (ch.type === "interface_declaration" || ch.type === "type_alias_declaration") add(named(ch, "name")?.text, { kind: "type", node: ch, line: lineSpan(ch) });
      else if (ch.type === "lexical_declaration" || ch.type === "variable_declaration") lexicals.push(ch);
    }
  };
  visit(root.namedChildren);
  for (const ch of lexicals) for (const v of ch.namedChildren) {
    const name = named(v, "name")?.text;
    let val = named(v, "value");
    while (val && (val.type === "as_expression" || val.type === "satisfies_expression" || val.type === "parenthesized_expression")) val = val.namedChildren[0] ?? null;
    if (name && val?.type === "array" && val.namedChildren.length && val.namedChildren.every((x) => x.type === "string" || x.type === "number")) consts.set(name, val.namedChildren.map((x) => (x.type === "number" ? Number(x.text) : unq(x.text))));
  }
  // a schema is `z.…`, or built from a schema already found (`Base.extend(…)`), so repeat until nothing new turns up
  const known = new Set<string>();
  for (let pass = 0; pass < 6; pass++) {
    let grew = false;
    for (const ch of lexicals) for (const v of ch.namedChildren) {
      const name = named(v, "name")?.text;
      if (v.type !== "variable_declarator" || !name || known.has(name) || !isZodCall(named(v, "value"), known)) continue;
      known.add(name); grew = true;
      add(name, { kind: "zod", node: v, line: lineSpan(ch) });
    }
    if (!grew) break;
  }

  const shapes: Shape[] = [];
  for (const [name, d] of decls) {
    if (shapes.length >= LIMITS.shapesPerFile) break;
    const c: Ctx = { path, decls, consts, partial: false, truncated: false, nodes: 0, stack: [name] };
    const t = d.kind === "zod" ? zodRoot(d.node, c, 0) : declType(d.node, c, 0);
    shapes.push({ name, root: t, source: d.kind === "zod" ? "zod" : "ts", evidence: { path, lines: d.line }, confidence: c.partial || c.truncated ? "medium" : "high", ...(c.partial ? { partial: true } : {}), ...(c.truncated ? { truncated: true } : {}) });
  }
  return { shapes };
}
