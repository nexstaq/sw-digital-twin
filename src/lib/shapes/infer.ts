import type { Parser } from "@/lib/ingest/parse";
import { inFile, lookup, resolveName, tsType, type Ctx } from "./ts";
import { LIMITS, UNKNOWN, describeType, lineSpan, prim, splitUndefined, type Field, type TypeNode } from "./types";

type N = ReturnType<Parser["parse"]>["rootNode"];

/**
 * What type does this expression have? Answered from what is written, never by running anything:
 *  - a declared type (`as T`, `: T`, a typed parameter, a function's return type) or a zod `.parse()`: read as declared;
 *  - a value (an object literal, a string, a number, a `const` with an initialiser): worked out from the value and marked `guessed`;
 *  - anything else: unknown, and the shape is marked partial, so no comparison can call it a match.
 */
export const FN_TYPES = new Set(["function_declaration", "generator_function_declaration", "function_expression", "function", "arrow_function", "method_definition"]);
const MAX_HOPS = 6; // variable -> variable -> ... : how far an identifier is followed

export const named = (n: N, f: string): N | null => n.childForFieldName(f);
/** the thing being called. `await send<T>(x)` parses as `(await send)<T>(x)`, so look through that await. */
export function fnOf(call: N): N | null {
  let f = named(call, "function");
  while (f && (f.type === "await_expression" || f.type === "parenthesized_expression")) f = f.namedChildren.find((x) => x.type !== "comment") ?? null;
  return f;
}
const unq = (s: string) => s.replace(/^['"`]|['"`]$/g, "");
const same = (a: N, b: N) => a.id === b.id;

function union(of: TypeNode[]): TypeNode {
  const seen = new Set<string>();
  const out: TypeNode[] = [];
  for (const t of of.flatMap((x) => (x.k === "union" ? x.of : [x]))) { const k = describeType(t, 0); if (!seen.has(k)) { seen.add(k); out.push(t); } }
  return out.length === 1 ? out[0] : { k: "union", of: out };
}
const partialUnknown = (c: Ctx): TypeNode => { c.partial = true; return UNKNOWN; };

// ------------------------------------------------------------------ scopes
export function paramNodes(fn: N): N[] {
  const ps = named(fn, "parameters");
  if (ps) return ps.namedChildren.filter((x) => x.type === "required_parameter" || x.type === "optional_parameter");
  const one = named(fn, "parameter");
  return one ? [one] : [];
}
export function paramName(p: N): string | null {
  if (p.type === "identifier") return p.text;
  const pat = named(p, "pattern");
  return pat?.type === "identifier" ? pat.text : null;
}
const paramAnnotation = (p: N): N | null => (p.type === "identifier" ? null : named(p, "type"));

type Binding = { kind: "var"; declarator: N } | { kind: "param"; param: N; fn: N };
/** the nearest declaration of `name` visible from `from`: a parameter of an enclosing function, or a `const`/`let` in an enclosing block or the module */
export function findBinding(name: string, from: N): Binding | null {
  for (let cur: N | null = from.parent; cur; cur = cur.parent) {
    if (FN_TYPES.has(cur.type)) for (const p of paramNodes(cur)) if (paramName(p) === name) return { kind: "param", param: p, fn: cur };
    if (cur.type === "statement_block" || cur.type === "program") {
      for (const ch of cur.namedChildren) {
        const d = ch.type === "export_statement" ? named(ch, "declaration") : ch;
        if (d && (d.type === "lexical_declaration" || d.type === "variable_declaration")) {
          for (const v of d.namedChildren) if (v.type === "variable_declarator" && named(v, "name")?.text === name) return { kind: "var", declarator: v };
        }
      }
    }
  }
  return null;
}

/** the function a node sits in, if any */
export function enclosingFn(n: N): N | null {
  for (let cur: N | null = n.parent; cur; cur = cur.parent) if (FN_TYPES.has(cur.type)) return cur;
  return null;
}

// ------------------------------------------------------------------ types of expressions
function declared(annot: N, c: Ctx): TypeNode { return tsType(annot, c, 0); }

export function typeOfExpr(n: N, c: Ctx, hops = 0): TypeNode {
  if (++c.nodes > LIMITS.nodesPerShape || hops > MAX_HOPS) { c.truncated = true; return UNKNOWN; }
  switch (n.type) {
    case "parenthesized_expression": case "await_expression": case "non_null_expression": {
      const inner = n.namedChildren.find((x) => x.type !== "comment");
      return inner ? typeOfExpr(inner, c, hops) : partialUnknown(c);
    }
    case "as_expression": case "satisfies_expression": {
      const kids = n.namedChildren.filter((x) => x.type !== "comment");
      const t = kids[1];
      if (!t) return partialUnknown(c);
      if (t.text === "const") return typeOfExpr(kids[0], c, hops);
      return declared(t, c);
    }
    case "string": case "template_string": c.guessed = true; return prim("string");
    case "number": c.guessed = true; return prim("number");
    case "true": case "false": c.guessed = true; return prim("boolean");
    case "null": c.guessed = true; return prim("null");
    case "undefined": c.guessed = true; return prim("undefined");
    case "array": {
      c.guessed = true;
      const els = n.namedChildren.filter((x) => x.type !== "comment");
      if (!els.length) return { k: "array", of: partialUnknown(c) };
      const ts = els.map((e) => (e.type === "spread_element" ? partialUnknown(c) : typeOfExpr(e, c, hops + 1)));
      return { k: "array", of: union(ts) };
    }
    case "object": return objectLiteral(n, c, hops);
    case "ternary_expression": {
      const a = named(n, "consequence"), b = named(n, "alternative");
      return a && b ? union([typeOfExpr(a, c, hops + 1), typeOfExpr(b, c, hops + 1)]) : partialUnknown(c);
    }
    case "binary_expression": {
      const op = named(n, "operator")?.text;
      const l = named(n, "left"), r = named(n, "right");
      if ((op === "??" || op === "||") && l && r) return union([typeOfExpr(l, c, hops + 1), typeOfExpr(r, c, hops + 1)]);
      if (op === "+" && l && r) { const lt = typeOfExpr(l, c, hops + 1), rt = typeOfExpr(r, c, hops + 1); if (describeType(lt) === "string" || describeType(rt) === "string") return prim("string"); }
      return partialUnknown(c);
    }
    case "new_expression": {
      const ctor = named(n, "constructor");
      if (ctor?.text === "Date") { c.guessed = true; return prim("date"); }
      return partialUnknown(c);
    }
    case "identifier": return identifierType(n, c, hops);
    case "member_expression": {
      const obj = named(n, "object"), prop = named(n, "property")?.text;
      if (!obj || !prop) return partialUnknown(c);
      // schema.safeParse(x).data
      if (prop === "data" && obj.type === "call_expression") { const t = zodParseType(obj, c); if (t) return t; }
      const base = typeOfExpr(obj, c, hops + 1);
      if (base.k === "object") { const f = base.fields.find((x) => x.name === prop); return f ? (f.optional ? union([f.type, prim("undefined")]) : f.type) : partialUnknown(c); }
      if (base.k === "record") return base.of;
      return partialUnknown(c);
    }
    case "call_expression": return callType(n, c, hops);
    default: return partialUnknown(c);
  }
}

function objectLiteral(n: N, c: Ctx, hops: number): TypeNode {
  c.guessed = true;
  const fields = new Map<string, Field>();
  for (const p of n.namedChildren) {
    if (p.type === "pair") {
      const k = named(p, "key"), v = named(p, "value");
      if (!k || !v || k.type === "computed_property_name") { c.partial = true; continue; }
      if (fields.size >= LIMITS.fieldsPerObject) { c.truncated = true; break; }
      const name = unq(k.text);
      // JSON leaves out a field whose value is undefined, so `x: cond ? "a" : undefined` is an optional field and `x: undefined` is no field
      const t = typeOfExpr(v, c, hops + 1);
      if (t.k === "prim" && t.t === "undefined") continue;
      const sp = splitUndefined(t);
      fields.set(name, { name, type: sp.type, optional: sp.optional });
    } else if (p.type === "shorthand_property_identifier") {
      fields.set(p.text, { name: p.text, type: identifierType(p, c, hops + 1), optional: false });
    } else if (p.type === "spread_element") {
      const inner = p.namedChildren[0];
      const t = inner ? typeOfExpr(inner, c, hops + 1) : UNKNOWN;
      if (t.k === "object") for (const f of t.fields) fields.set(f.name, f); else c.partial = true;
    } else if (p.type !== "comment") c.partial = true; // a method, a getter
  }
  return { k: "object", fields: [...fields.values()] };
}

function identifierType(n: N, c: Ctx, hops: number): TypeNode {
  if (n.text === "undefined") { c.guessed = true; return prim("undefined"); }
  const b = findBinding(n.text, n);
  if (!b) return partialUnknown(c);
  if (b.kind === "param") { const a = paramAnnotation(b.param); return a ? declared(a, c) : partialUnknown(c); }
  const annot = named(b.declarator, "type");
  if (annot) return declared(annot, c);
  const init = named(b.declarator, "value");
  return init ? typeOfExpr(init, c, hops + 1) : partialUnknown(c);
}

/** `Schema.parse(x)` / `Schema.parseAsync(x)` / `Schema.safeParse(x)` -> the schema's type */
export function zodParseType(call: N, c: Ctx): TypeNode | null {
  const fn = fnOf(call);
  if (fn?.type !== "member_expression") return null;
  const prop = named(fn, "property")?.text;
  if (prop !== "parse" && prop !== "parseAsync" && prop !== "safeParse" && prop !== "safeParseAsync") return null;
  const obj = named(fn, "object");
  if (obj?.type !== "identifier") return null;
  const hit = lookup(c, obj.text);
  if (hit?.decl.kind !== "zod") return null;
  return resolveName(obj.text, c, 0);
}

/** the declared parameter or return type of a function we can find by name, if any */
export function calleeFn(call: N, c: Ctx): { fn: N; file: Ctx["file"] } | null {
  const callee = fnOf(call);
  if (callee?.type !== "identifier") return null;
  const hit = lookup(c, callee.text);
  return hit?.decl.kind === "fn" ? { fn: hit.decl.node, file: hit.file } : null;
}

function callType(n: N, c: Ctx, hops: number): TypeNode {
  const z = zodParseType(n, c);
  if (z) return z;
  const callee = fnOf(n);
  const text = callee?.text ?? "";
  if (/^(String|Number|Boolean)$/.test(text)) { c.guessed = true; return prim(text === "String" ? "string" : text === "Number" ? "number" : "boolean"); }
  if (/(^|\.)(toISOString|toString|randomUUID|toLocaleString|toFixed)$/.test(text)) { c.guessed = true; return prim("string"); }
  if (text === "Date.now") { c.guessed = true; return prim("number"); }
  const target = calleeFn(n, c);
  if (target) {
    const rt = named(target.fn, "return_type");
    if (rt) return inFile(c, target.file, () => declared(rt, c));
    return partialUnknown(c); // a function with no declared return type: its body is not evaluated
  }
  void hops;
  return partialUnknown(c);
}

// ------------------------------------------------------------------ where a value is used: what does that say its type is?
/**
 * Given places where a value comes into the code (`await req.json()`, `job.data`, a handler's `message` parameter), find a declared type
 * from how it is used next: `as T`, `const x: T = …`, `Schema.parse(x)`, `return x` from a function declared to return T, or passing it
 * to a function whose parameter is typed. Returns null when no use says what it is.
 */
export function typeFromUses(refs: N[], c: Ctx, seen = new Set<number>(), hops = 0): { t: TypeNode; at: N } | null {
  if (hops > 3) return null;
  for (const r of refs) {
    let cur: N = r;
    // climb out of wrappers: await, parentheses, non-null
    while (cur.parent && (cur.parent.type === "await_expression" || cur.parent.type === "parenthesized_expression" || cur.parent.type === "non_null_expression")) cur = cur.parent;
    const parent = cur.parent;
    if (!parent) continue;
    if (parent.type === "as_expression" || parent.type === "satisfies_expression") {
      const t = parent.namedChildren.filter((x) => x.type !== "comment")[1];
      if (t && !same(parent.namedChildren[0], t) && t.text !== "const") return { t: declared(t, c), at: parent };
    }
    if (parent.type === "variable_declarator" && named(parent, "value") && same(named(parent, "value")!, cur)) {
      const annot = named(parent, "type");
      if (annot) return { t: declared(annot, c), at: parent };
      const nm = named(parent, "name");
      if (nm?.type === "identifier" && !seen.has(parent.id)) {
        seen.add(parent.id);
        const scope = enclosingFn(parent)?.childForFieldName("body") ?? parent.tree.rootNode;
        const uses = scope.descendantsOfType("identifier").filter((x) => x.text === nm.text && !same(x, nm) && x.parent && !(x.parent.type === "pair" && x.parent.childForFieldName("key") && same(x.parent.childForFieldName("key")!, x)));
        const r2 = typeFromUses(uses, c, seen, hops + 1);
        if (r2) return r2;
      }
    }
    if (parent.type === "arguments" && parent.parent?.type === "call_expression") {
      const call = parent.parent;
      const idx = parent.namedChildren.filter((x) => x.type !== "comment").findIndex((x) => same(x, cur));
      const z = zodParseType(call, c);
      if (z && idx === 0) return { t: z, at: call };
      const tgt = calleeFn(call, c);
      const p = tgt ? paramNodes(tgt.fn)[idx] : undefined;
      const annot = p ? paramAnnotation(p) : null;
      if (tgt && annot) return { t: inFile(c, tgt.file, () => declared(annot, c)), at: call };
    }
    if (parent.type === "return_statement" || (parent.type === "arrow_function" && named(parent, "body") && same(named(parent, "body")!, cur))) {
      const fn = parent.type === "arrow_function" ? parent : enclosingFn(parent);
      const rt = fn ? named(fn, "return_type") : null;
      if (rt) return { t: declared(rt, c), at: rt };
    }
  }
  return null;
}

export const lines = (n: N) => lineSpan(n);
