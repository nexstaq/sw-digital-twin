import { z } from "zod";
import type { Block } from "./blocks";
import type { Field, Shape, TypeNode } from "./types";

/**
 * Optional, model-assisted pass. Where the rules could not read a shape (an untyped `res.json()`, a value from a package), an assistant that
 * has read the code may PROPOSE one. A proposal is data, not an answer, and it is re-checked here before it is used:
 *   - it must cite a file inside the repository and the lines it was read from;
 *   - every field name and every enum value it names must actually appear in those lines;
 *   - it only ever replaces a shape the rules marked unknown; it never overrides one that was read.
 * An accepted proposal is labelled `inferred` and `partial`, so a comparison using it can raise a mismatch or stay "not proven", and can
 * never report a match.
 *
 * Compact notation, one JSON value per shape:
 *   "string" | "number" | "boolean" | "null" | "date" | "bigint"        a primitive
 *   "'a'|'b'"                                                           a list of allowed values
 *   ["string"]                                                          a list of that
 *   { "id": "string", "note?": "string", "items": [{ "qty": "number" }] }   an object; a trailing ? marks a field optional
 */
const Proposal = z.object({
  repo: z.string().max(200).optional(),
  key: z.string().max(200),
  part: z.string().max(60),
  side: z.enum(["sent", "expected"]),
  evidence: z.object({ path: z.string().max(300), lines: z.string().regex(/^\d{1,6}(-\d{1,6})?$/) }),
  shape: z.unknown(),
});
export type ProposalInput = z.infer<typeof Proposal>;
export const ProposalFile = z.array(Proposal).max(50);

export interface Applied { key: string; part: string; side: string; repo: string; blocks: number }
export interface Rejected { key: string; part: string; reason: string }

const PRIMS = new Set(["string", "number", "boolean", "null", "date", "bigint"]);
const MAX_DEPTH = 6, MAX_FIELDS = 60, MAX_LINES = 200;

/** the compact notation -> a TypeNode, plus the names and values it asserts (to be found in the cited lines) */
export function fromCompact(v: unknown, claims: Set<string> = new Set(), depth = 0): { node: TypeNode; claims: Set<string> } | string {
  if (depth > MAX_DEPTH) return "nested too deeply";
  if (typeof v === "string") {
    const s = v.trim();
    if (PRIMS.has(s)) return { node: { k: "prim", t: s as never }, claims };
    const lits = s.split("|").map((x) => x.trim());
    const vals = lits.map((x) => /^'([^']{1,60})'$/.exec(x)?.[1] ?? /^"([^"]{1,60})"$/.exec(x)?.[1]);
    if (lits.length && vals.every((x): x is string => typeof x === "string")) { vals.forEach((x) => claims.add(x)); return { node: vals.length === 1 ? { k: "literal", v: vals[0] } : { k: "enum", v: vals }, claims }; }
    return `"${s.slice(0, 40)}" is not a type (use string, number, boolean, null, date, bigint, or 'a'|'b')`;
  }
  if (Array.isArray(v)) {
    if (v.length !== 1) return "a list must give exactly one item type, like [\"string\"]";
    const inner = fromCompact(v[0], claims, depth + 1);
    return typeof inner === "string" ? inner : { node: { k: "array", of: inner.node }, claims };
  }
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length > MAX_FIELDS) return `more than ${MAX_FIELDS} fields`;
    const fields: Field[] = [];
    for (const [rawName, t] of entries) {
      const optional = rawName.endsWith("?");
      const name = optional ? rawName.slice(0, -1) : rawName;
      if (!/^[\w$-]{1,60}$/.test(name)) return `"${rawName.slice(0, 40)}" is not a field name`;
      const inner = fromCompact(t, claims, depth + 1);
      if (typeof inner === "string") return `${name}: ${inner}`;
      claims.add(name);
      fields.push({ name, type: inner.node, optional });
    }
    return { node: { k: "object", fields }, claims };
  }
  return "expected a type, a list or an object";
}

const span = (lines: string): [number, number] => { const [a, b] = lines.split("-").map(Number); return [a, b ?? a]; };
const mentions = (text: string, name: string) => new RegExp(`(^|[^\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w$]|$)`).test(text);

export interface RepoScan { repo: string; blocks: Block[]; read: (rel: string) => Promise<string | null> }

/** validates each proposal against the code it cites and, if it holds, puts it where the rules found nothing. Mutates the blocks of `scans`. */
export async function applyProposals(scans: RepoScan[], raw: unknown): Promise<{ applied: Applied[]; rejected: Rejected[] }> {
  const parsed = ProposalFile.safeParse(raw);
  if (!parsed.success) return { applied: [], rejected: [{ key: "(file)", part: "", reason: `not a list of proposals: ${parsed.error.issues[0]?.message ?? "invalid"}` }] };
  const applied: Applied[] = [], rejected: Rejected[] = [];

  for (const p of parsed.data) {
    const no = (reason: string) => rejected.push({ key: p.key, part: p.part, reason });
    const scan = scans.find((s) => s.repo === p.repo) ?? (scans.length === 1 ? scans[0] : undefined);
    if (!scan) { no(p.repo ? `no scanned repository named ${p.repo}` : "several repositories were scanned; name the repo"); continue; }

    const targets = scan.blocks.flatMap((b) => (b.key === p.key ? (p.side === "sent" ? b.outputs : b.inputs).filter((c) => c.label.startsWith(p.part) && "unknown" in c.shape).map((c) => ({ b, c })) : []));
    if (!targets.length) { no(`no block ${p.key} in ${scan.repo} has an unreadable ${p.side} "${p.part}" (the rules' reading is never overridden)`); continue; }

    const conv = fromCompact(p.shape);
    if (typeof conv === "string") { no(`the shape is not valid: ${conv}`); continue; }

    const [a, b] = span(p.evidence.lines);
    if (b < a || b - a + 1 > MAX_LINES) { no(`the cited lines must be a range of at most ${MAX_LINES} lines`); continue; }
    const text = await scan.read(p.evidence.path);
    if (text === null) { no(`${p.evidence.path} cannot be read inside the repository`); continue; }
    const cited = text.split("\n").slice(a - 1, b).join("\n");
    const missing = [...conv.claims].filter((c) => !mentions(cited, c));
    if (missing.length) { no(`not found in ${p.evidence.path}:${p.evidence.lines}: ${missing.slice(0, 6).join(", ")}`); continue; }

    const shape: Shape = { name: `${p.key} ${p.part} (proposed)`, root: conv.node, source: "inferred", evidence: { repo: scan.repo, path: p.evidence.path, lines: p.evidence.lines }, confidence: "medium", partial: true };
    for (const t of targets) t.c.shape = shape;
    applied.push({ key: p.key, part: p.part, side: p.side, repo: scan.repo, blocks: targets.length });
  }
  return { applied, rejected };
}
