import { describeType, splitUndefined, type Field, type Shape, type TypeNode, type UnknownShape } from "./types";

/**
 * Does what a producer sends fit what a consumer expects? Compared field by field.
 *
 * - match:      the same fields with the same types, both sides fully read
 * - compatible: everything the consumer needs is sent, with the right types; the producer sends more, or the consumer accepts more
 * - mismatch:   something the consumer needs is missing, or has the wrong type, or may be left out
 * - unknown:    a side could not be read, or part of it could not, and no definite problem was found in what could be.
 *               This is never reported as a match.
 */
export type Verdict = "match" | "compatible" | "mismatch" | "unknown";
export type DiffKind = "missing" | "type" | "optional" | "extra" | "unused" | "unproven";
export interface Diff {
  /** `$` is the whole value; `$.items[].sku` is the sku of each item */
  path: string;
  kind: DiffKind;
  producer?: string;
  consumer?: string;
  note: string;
  hint?: string;
}
export interface Comparison {
  verdict: Verdict;
  diffs: Diff[];
  /** why the verdict is unknown, in plain words (also set for a mismatch when part of the shape could not be read) */
  reasons: string[];
  /** "inferred": at least one side was worked out from values rather than a declared type or schema */
  trust: "declared" | "inferred";
  /** changes when the verdict or any difference changes; a person's decision records it */
  fingerprint: string;
}

const isUnknownShape = (x: Shape | UnknownShape): x is UnknownShape => "unknown" in x;
const ERROR_KINDS = new Set<DiffKind>(["missing", "type", "optional"]);

export function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

// ------------------------------------------------------------------ the comparison
interface Ctx { out: Diff[]; producerPartial: boolean }
const d = (t: TypeNode) => describeType(t);
const push = (c: Ctx, x: Diff) => { if (!c.out.some((y) => y.path === x.path && y.kind === x.kind && y.note === x.note && y.producer === x.producer)) c.out.push(x); };
const unproven = (c: Ctx, path: string, note: string, p?: TypeNode, k?: TypeNode) => push(c, { path, kind: "unproven", note, ...(p ? { producer: d(p) } : {}), ...(k ? { consumer: d(k) } : {}) });
const typeDiff = (c: Ctx, path: string, p: TypeNode, k: TypeNode, note: string) => push(c, { path, kind: "type", producer: d(p), consumer: d(k), note });

const jsType = (v: string | number | boolean) => typeof v;
const PRIM_OF_JS: Record<string, string> = { string: "string", number: "number", boolean: "boolean" };

/** `"a" | "b"` and `z.enum(["a","b"])` are the same thing; make them the same node so they compare as one */
function canon(t: TypeNode): TypeNode {
  if (t.k !== "union") return t;
  const flat = t.of.flatMap((x) => (x.k === "union" ? x.of : [x]));
  const vals: (string | number)[] = [];
  for (const m of flat) {
    if (m.k === "literal" && (typeof m.v === "string" || typeof m.v === "number")) vals.push(m.v);
    else if (m.k === "enum") vals.push(...m.v);
    else return t;
  }
  return vals.length > 1 ? { k: "enum", v: [...new Set(vals)] } : t;
}

function assign(p0: TypeNode, k0: TypeNode, path: string, c: Ctx, depth: number): void {
  const p = canon(p0), k = canon(k0);
  if (depth > 8) return unproven(c, path, "nested too deeply to compare");
  if (k.k === "prim" && k.t === "any") return; // the consumer accepts anything
  if (k.k === "unknown") return unproven(c, path, "what the consumer expects here could not be read", p);
  if (p.k === "unknown") return unproven(c, path, "what the producer sends here could not be read", undefined, k);
  if (p.k === "prim" && p.t === "any") return unproven(c, path, "the producer declares this as any, so it could be anything", undefined, k);
  if (p.k === "ref" || k.k === "ref") return unproven(c, path, `the type ${(p.k === "ref" ? p : (k as { name: string })).name.replace(/^<|\?>$/g, "")} is declared outside what was read`, p, k);

  if (p.k === "union") { for (const m of p.of) assign(m, k, path, c, depth + 1); return; }
  if (k.k === "union") {
    let best: Diff[] | null = null;
    for (const m of k.of) {
      const sub: Ctx = { out: [], producerPartial: c.producerPartial };
      assign(p, m, path, sub, depth + 1);
      if (!sub.out.length) return;
      if (!sub.out.some((x) => ERROR_KINDS.has(x.kind)) && !best) best = sub.out;
    }
    if (best) { for (const x of best) push(c, x); return; }
    return typeDiff(c, path, p, k, "matches none of the types the consumer accepts");
  }

  switch (k.k) {
    case "prim": {
      if (p.k === "prim") {
        if (p.t === k.t) return;
        if (p.t === "date" && k.t === "string") return; // a Date is sent as an ISO string
        if (p.t === "string" && k.t === "date") return typeDiff(c, path, p, k, "JSON carries a date as a string, so the consumer receives a string, not a Date");
        return typeDiff(c, path, p, k, `${p.t} is not ${k.t}`);
      }
      if (p.k === "literal") return PRIM_OF_JS[jsType(p.v)] === k.t ? undefined : typeDiff(c, path, p, k, `${jsType(p.v)} is not ${k.t}`);
      if (p.k === "enum") return p.v.every((x) => PRIM_OF_JS[jsType(x)] === k.t) ? undefined : typeDiff(c, path, p, k, `some of its values are not ${k.t}`);
      return typeDiff(c, path, p, k, `${d(p)} is not ${k.t}`);
    }
    case "literal": {
      if (p.k === "literal" && p.v === k.v) return;
      if (p.k === "enum" && p.v.length === 1 && p.v[0] === k.v) return;
      return typeDiff(c, path, p, k, `the consumer accepts only ${JSON.stringify(k.v)}`);
    }
    case "enum": {
      if (p.k === "literal" && (k.v as (string | number | boolean)[]).includes(p.v)) return;
      if (p.k === "enum") { const bad = p.v.filter((x) => !k.v.includes(x)); return bad.length ? typeDiff(c, path, p, k, `the consumer does not accept ${bad.map((x) => JSON.stringify(x)).join(", ")}`) : undefined; }
      return typeDiff(c, path, p, k, "the producer may send values the consumer's list does not include");
    }
    case "object": {
      if (p.k === "record") return unproven(c, path, "the producer sends a free-form map but the consumer expects named fields", p, k);
      if (p.k !== "object") return typeDiff(c, path, p, k, `${d(p)} is not an object`);
      return objects(p.fields, k.fields, path, c, depth);
    }
    case "record": {
      if (p.k === "record") return assign(p.of, k.of, `${path}[*]`, c, depth + 1);
      if (p.k === "object") { for (const f of p.fields) assign(f.type, k.of, `${path}.${f.name}`, c, depth + 1); return; }
      return typeDiff(c, path, p, k, `${d(p)} is not a map`);
    }
    case "array": {
      if (p.k === "array") return assign(p.of, k.of, `${path}[]`, c, depth + 1);
      if (p.k === "tuple") { p.of.forEach((x, i) => assign(x, k.of, `${path}[${i}]`, c, depth + 1)); return; }
      return typeDiff(c, path, p, k, `${d(p)} is not a list`);
    }
    case "tuple": {
      if (p.k === "tuple" && p.of.length === k.of.length) { p.of.forEach((x, i) => assign(x, k.of[i], `${path}[${i}]`, c, depth + 1)); return; }
      return typeDiff(c, path, p, k, p.k === "tuple" ? "the lists have different lengths" : "the producer's list may have a different length");
    }
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function near(a: string, b: string): boolean {
  if (norm(a) === norm(b)) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  const m: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length] <= 2;
}

function objects(pf: Field[], kf: Field[], path: string, c: Ctx, depth: number): void {
  const pm = new Map(pf.map((f) => [f.name, f] as const));
  const km = new Map(kf.map((f) => [f.name, f] as const));
  for (const f of kf) {
    const at = `${path}.${f.name}`;
    const sent = pm.get(f.name);
    if (!sent) {
      if (f.optional) { push(c, { path: at, kind: "unused", consumer: d(f.type), note: "the consumer accepts it, the producer never sends it" }); continue; }
      if (c.producerPartial) { push(c, { path: at, kind: "unproven", consumer: d(f.type), note: "not seen in what the producer sends, but part of the producer's shape could not be read" }); continue; }
      // a field that is sent under another name, with the same type, is probably a rename
      const guess = pf.find((x) => !km.has(x.name) && d(x.type) === d(f.type) && near(x.name, f.name)) ?? pf.find((x) => !km.has(x.name) && near(x.name, f.name));
      push(c, { path: at, kind: "missing", consumer: d(f.type), note: "the consumer requires it, the producer does not send it", ...(guess ? { hint: `the producer sends "${guess.name}" (${d(guess.type)}); was it renamed?` } : {}) });
      continue;
    }
    // an `undefined` in what is sent is the same as leaving the field out (JSON drops it)
    const sp = splitUndefined(sent.type);
    const mayBeAbsent = sent.optional || sp.optional;
    if (mayBeAbsent && !f.optional) push(c, { path: at, kind: "optional", producer: `${d(sp.type)} (optional)`, consumer: d(f.type), note: "the producer may leave it out, the consumer requires it" });
    if (sp.type.k === "unknown" && sp.optional && sent.type.k === "prim") continue; // only ever undefined
    assign(sp.type, f.type, at, c, depth + 1);
  }
  for (const f of pf) if (!km.has(f.name)) push(c, { path: `${path}.${f.name}`, kind: "extra", producer: d(f.type), note: "the producer sends it, the consumer does not use it" });
}

const sideWhy = (who: "producer" | "consumer", s: Shape): string | null => {
  if (s.partial) return `Part of the ${who}'s shape could not be read (a type from a package, a transform, a cycle or an untyped value).`;
  if (s.truncated) return `The ${who}'s shape is larger than the reader's limits, so only part of it was read.`;
  return null;
};

export function compareShapes(producer: Shape | UnknownShape, consumer: Shape | UnknownShape): Comparison {
  const trust = (!isUnknownShape(producer) && producer.source === "inferred") || (!isUnknownShape(consumer) && consumer.source === "inferred") ? "inferred" : "declared";
  const done = (verdict: Verdict, diffs: Diff[], reasons: string[]): Comparison => ({ verdict, diffs, reasons, trust, fingerprint: fnv(JSON.stringify([verdict, diffs.map((x) => [x.path, x.kind, x.producer, x.consumer])])) });

  const reasons: string[] = [];
  if (isUnknownShape(producer)) reasons.push(`Producer: ${producer.reason}`);
  if (isUnknownShape(consumer)) reasons.push(`Consumer: ${consumer.reason}`);
  if (isUnknownShape(producer) || isUnknownShape(consumer)) return done("unknown", [], reasons);

  const ctx: Ctx = { out: [], producerPartial: !!(producer.partial || producer.truncated) };
  assign(producer.root, consumer.root, "$", ctx, 0);
  const w1 = sideWhy("producer", producer), w2 = sideWhy("consumer", consumer);
  if (w1) reasons.push(w1);
  if (w2) reasons.push(w2);
  const errors = ctx.out.filter((x) => ERROR_KINDS.has(x.kind));
  const unprov = ctx.out.filter((x) => x.kind === "unproven");
  const extras = ctx.out.filter((x) => x.kind === "extra" || x.kind === "unused");
  if (errors.length) return done("mismatch", ctx.out, reasons);
  if (unprov.length || reasons.length) { if (unprov.length) reasons.push(...unprov.slice(0, 3).map((x) => `${x.path}: ${x.note}`)); return done("unknown", ctx.out, reasons); }
  return done(extras.length ? "compatible" : "match", ctx.out, reasons);
}
