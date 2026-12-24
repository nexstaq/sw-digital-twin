import type { TypeNode } from "./types";

/**
 * Made-up sample data built from a shape, and a check of a sample against a shape. This is a second, independent opinion next to
 * `compareShapes`: that compares two types; this builds values the sender could legitimately produce and asks whether the receiver would
 * accept them. Values are invented here ("example", 1, true); no real data is ever read or used. Nothing is sent anywhere.
 */
class SampleDate { constructor(readonly iso: string) {} toJSON() { return this.iso; } }
const UNDEF = Symbol("absent");
type V = unknown;

export interface Issue { path: string; message: string }
export interface Sample { label: string; value: V; json: string }
export interface SampleSet { samples: Sample[]; /** where the shape cannot be sampled (unknown, any, an unresolved type); a sample would be a guess */ blind: string[] }

const MAX_SAMPLES = 8;
const MAX_VARIANTS = 6;
const MAX_DEPTH = 10;

const arity = (t: TypeNode, depth = 0): number => {
  if (depth > MAX_DEPTH) return 1;
  switch (t.k) {
    case "union": return Math.max(t.of.length, ...t.of.map((x) => arity(x, depth + 1)));
    case "enum": return t.v.length;
    case "object": return Math.max(1, ...t.fields.map((f) => arity(f.type, depth + 1)));
    case "array": case "record": return arity(t.of, depth + 1);
    case "tuple": return Math.max(1, ...t.of.map((x) => arity(x, depth + 1)));
    default: return 1;
  }
};

interface Gen { mode: "min" | "full"; pick: number; blind: Set<string> }
function gen(t: TypeNode, path: string, g: Gen, depth: number): V {
  if (depth > MAX_DEPTH) { g.blind.add(`${path} (nested too deeply)`); return null; }
  switch (t.k) {
    case "prim":
      switch (t.t) {
        case "string": return "example";
        case "number": case "bigint": return 1;
        case "boolean": return true;
        case "null": return null;
        case "undefined": return UNDEF;
        case "date": return new SampleDate("2026-01-01T00:00:00.000Z");
        case "any": g.blind.add(`${path} (declared as any)`); return null;
      }
      return null;
    case "literal": return t.v;
    case "enum": return t.v[g.pick % t.v.length];
    case "object": {
      const o: Record<string, V> = {};
      for (const f of t.fields) {
        if (f.optional && g.mode === "min") continue;
        const v = gen(f.type, `${path}.${f.name}`, g, depth + 1);
        if (v !== UNDEF) o[f.name] = v;
      }
      return o;
    }
    case "record": { const v = gen(t.of, `${path}[*]`, g, depth + 1); return v === UNDEF ? {} : { example: v }; }
    case "array": { const v = gen(t.of, `${path}[]`, g, depth + 1); return v === UNDEF ? [] : [v]; }
    case "tuple": return t.of.map((x, i) => { const v = gen(x, `${path}[${i}]`, g, depth + 1); return v === UNDEF ? null : v; });
    case "union": {
      const flat = t.of.flatMap((x) => (x.k === "union" ? x.of : [x]));
      return gen(flat[g.pick % flat.length], path, g, depth + 1);
    }
    case "ref": g.blind.add(`${path} (the type ${t.name.replace(/^<|\?>$/g, "")} is declared outside what was read)`); return null;
    case "unknown": g.blind.add(`${path} (could not be read)`); return null;
  }
}

/** up to MAX_SAMPLES different values the shape allows: required fields only and all fields, for each variant of its unions and enums (the first MAX_VARIANTS) */
export function buildSamples(root: TypeNode): SampleSet {
  const blind = new Set<string>();
  const out: Sample[] = [];
  const seen = new Set<string>();
  const k = Math.min(MAX_VARIANTS, arity(root));
  for (let pick = 0; pick < k; pick++) for (const mode of ["min", "full"] as const) {
    const v = gen(root, "$", { mode, pick, blind }, 0);
    if (v === UNDEF) continue;
    const json = JSON.stringify(v, null, 2) ?? "null";
    if (seen.has(json) || out.length >= MAX_SAMPLES) continue;
    seen.add(json);
    out.push({ label: `${mode === "min" ? "required fields only" : "all fields"}${k > 1 ? ` · variant ${pick + 1}` : ""}`, value: v, json });
  }
  return { samples: out, blind: [...blind].slice(0, 6) };
}

// ------------------------------------------------------------------ checking a sample against what the receiver expects
export interface Verdict { issues: Issue[]; /** places where what the receiver expects could not be read, so nothing can be said */ blind: string[] }
const kindOf = (v: V) => (v === null ? "null" : v instanceof SampleDate ? "a date" : Array.isArray(v) ? "a list" : typeof v === "object" ? "an object" : `a ${typeof v}`);

function check(v: V, t: TypeNode, path: string, out: Verdict, depth: number): void {
  const bad = (message: string): void => { out.issues.push({ path, message }); };
  if (depth > MAX_DEPTH) { out.blind.push(`${path} (nested too deeply)`); return; }
  switch (t.k) {
    case "unknown": out.blind.push(`${path} (could not be read)`); return;
    case "ref": out.blind.push(`${path} (the type ${t.name.replace(/^<|\?>$/g, "")} is declared outside what was read)`); return;
    case "prim": {
      if (t.t === "any") return;
      if (v === UNDEF) return t.t === "undefined" ? undefined : bad("it is missing");
      const ok = t.t === "string" ? typeof v === "string" || v instanceof SampleDate
        : t.t === "number" ? typeof v === "number"
        : t.t === "boolean" ? typeof v === "boolean"
        : t.t === "null" ? v === null
        : t.t === "date" ? v instanceof SampleDate
        : t.t === "undefined" ? false
        : false; // bigint: JSON has no bigint, and a number is not one
      if (ok) return;
      if (t.t === "date" && typeof v === "string") return bad("it arrives as a string; JSON has no dates, so the receiver gets a string, not a Date");
      return bad(`${kindOf(v)} arrives where ${t.t === "date" ? "a date" : `a ${t.t}`} is expected`);
    }
    case "literal": return v === t.v ? undefined : bad(v === UNDEF ? "it is missing" : `${JSON.stringify(v)} arrives where only ${JSON.stringify(t.v)} is accepted`);
    case "enum": return (t.v as unknown[]).includes(v) ? undefined : bad(v === UNDEF ? "it is missing" : `${JSON.stringify(v)} is not one of ${t.v.map((x) => JSON.stringify(x)).join(", ")}`);
    case "object": {
      if (v === UNDEF) return bad("it is missing");
      if (v === null || typeof v !== "object" || Array.isArray(v) || v instanceof SampleDate) return bad(`${kindOf(v)} arrives where an object is expected`);
      const o = v as Record<string, V>;
      for (const f of t.fields) {
        const has = Object.prototype.hasOwnProperty.call(o, f.name);
        if (!has) { if (!f.optional) check(UNDEF, f.type, `${path}.${f.name}`, out, depth + 1); continue; }
        check(o[f.name], f.type, `${path}.${f.name}`, out, depth + 1);
      }
      return;
    }
    case "record": {
      if (v === UNDEF) return bad("it is missing");
      if (v === null || typeof v !== "object" || Array.isArray(v) || v instanceof SampleDate) return bad(`${kindOf(v)} arrives where a map is expected`);
      for (const x of Object.values(v as Record<string, V>)) check(x, t.of, `${path}[*]`, out, depth + 1);
      return;
    }
    case "array": {
      if (v === UNDEF) return bad("it is missing");
      if (!Array.isArray(v)) return bad(`${kindOf(v)} arrives where a list is expected`);
      for (const x of v) check(x, t.of, `${path}[]`, out, depth + 1);
      return;
    }
    case "tuple": {
      if (v === UNDEF) return bad("it is missing");
      if (!Array.isArray(v) || v.length !== t.of.length) return bad(`a list of exactly ${t.of.length} items is expected`);
      t.of.forEach((x, i) => check(v[i], x, `${path}[${i}]`, out, depth + 1));
      return;
    }
    case "union": {
      let blindOnly: string[] | null = null;
      for (const m of t.of) {
        const sub: Verdict = { issues: [], blind: [] };
        check(v, m, path, sub, depth + 1);
        if (!sub.issues.length && !sub.blind.length) return;
        if (!sub.issues.length) blindOnly = sub.blind;
      }
      if (blindOnly) { out.blind.push(...blindOnly); return; }
      return bad(v === UNDEF ? "it is missing" : `it matches none of the types accepted here (${t.of.length})`);
    }
  }
}

export function checkSample(value: V, expected: TypeNode): Verdict {
  const out: Verdict = { issues: [], blind: [] };
  check(value, expected, "$", out, 0);
  return { issues: out.issues, blind: [...new Set(out.blind)].slice(0, 6) };
}
