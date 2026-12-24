import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { listFiles, makeReader } from "@/lib/ingest/repo";
import { testHandoff as handoffTest } from "./handoffTest";
import { applyProposals, type RepoScan } from "./proposals";
import { pairHandoffs, type HandoffCheck } from "./pair";
import { scanContracts, type ScanContracts } from "./scan";
import { describeType, type Shape, type UnknownShape } from "./types";

/**
 * The Shape Reader on a folder, for people and for assistants (the `read-data-shapes` skill and `shape-reader` agent call this).
 *   shapes scan <dir>                      what the folder's routes, calls, queues and events send and expect
 *   shapes pair <dirA> <dirB> [...]        which output of one goes into which input of another, and whether they match
 * Options: --json (the same data the twin stores), --test (add the sample test per handoff), --proposals <file> (re-checked suggestions
 * for shapes the rules could not read), --fail-on-mismatch (exit 1 if any handoff is a mismatch). A folder can be `name=path`.
 * Reads files inside the folders only, runs nothing, sends nothing, and writes nothing.
 */
export interface CliResult { code: number; out: string; err: string }

const USAGE = `Usage:
  shapes scan <dir> [--json]
  shapes pair <dirA> <dirB> [<dirC>...] [--json] [--test] [--proposals file.json] [--fail-on-mismatch]
A folder may be written name=path to label it (default: the folder's name).`;

const isShape = (s: Shape | UnknownShape): s is Shape => !("unknown" in s);
const shapeText = (s: Shape | UnknownShape) => (isShape(s) ? `${describeType(s.root)}${s.partial ? "  (partly read)" : ""}${s.source === "inferred" ? "  (inferred)" : ""}` : `unknown: ${s.reason}`);

async function scanDir(spec: string, used: Set<string>): Promise<RepoScan & { scan: ScanContracts; files: number } | string> {
  const eq = spec.indexOf("=");
  const dir = path.resolve(eq > 0 && !spec.slice(0, eq).includes(path.sep) ? spec.slice(eq + 1) : spec);
  let name = eq > 0 && !spec.slice(0, eq).includes(path.sep) ? spec.slice(0, eq) : path.basename(dir);
  try { if (!(await stat(dir)).isDirectory()) return `${spec} is not a folder`; } catch { return `${spec} cannot be read`; }
  for (let n = 2; used.has(name); n++) name = `${name}-${n}`;
  used.add(name);
  const read = makeReader(dir);
  const files = await listFiles(dir);
  const scan = await scanContracts(files, read);
  return { repo: name, blocks: scan.blocks, read, scan, files: files.length };
}

function scanText(r: { repo: string; scan: ScanContracts; files: number }): string {
  const { blocks } = r.scan;
  const by = (k: string) => blocks.filter((b) => b.kind === k).length;
  const out = [`${r.repo}: ${r.files} files listed, ${blocks.length} blocks (${by("http-route")} routes, ${by("http-call")} calls, ${by("queue-send") + by("queue-receive")} queue, ${by("event-emit") + by("event-listen")} event)`];
  for (const b of blocks) {
    out.push("", `${b.key}   [${b.kind}]   ${b.path}:${b.lines}`);
    for (const c of b.outputs) out.push(`  sends     ${c.label}: ${shapeText(c.shape)}`);
    for (const c of b.inputs) out.push(`  expects   ${c.label}: ${shapeText(c.shape)}`);
    for (const n of b.notes) out.push(`  note      ${n}`);
  }
  for (const n of r.scan.notes) out.push("", `Not read: ${n}`);
  if (r.scan.tracing) out.push("", r.scan.tracing.otel.length ? `Tracing libraries in package.json: ${r.scan.tracing.otel.join(", ")}` : "No tracing library in package.json.");
  return out.join("\n");
}

const VERDICT = { match: "MATCH", compatible: "COMPATIBLE", unknown: "NOT PROVEN", mismatch: "MISMATCH" } as const;
function handoffText(h: HandoffCheck, test?: ReturnType<typeof handoffTest>): string {
  const out = [`${VERDICT[h.verdict]}   ${h.key}`, `  ${h.from.repo}: ${h.from.path}:${h.from.lines}  ->  ${h.to.repo}: ${h.to.path}:${h.to.lines}`];
  for (const c of h.checks) {
    out.push(`  ${c.label}: ${VERDICT[c.comparison.verdict]}${c.comparison.trust === "inferred" ? " (uses an inferred shape)" : ""}`, `    sent:     ${shapeText(c.producer)}`, `    expected: ${shapeText(c.consumer)}`);
    for (const d of c.comparison.diffs.filter((x) => x.kind !== "unused")) out.push(`    ${d.path}  ${d.kind}: ${d.note}${d.hint ? ` (${d.hint})` : ""}`);
    for (const r of c.comparison.reasons.filter((x) => !x.startsWith("$"))) out.push(`    ${r}`);
    const t = test?.parts.find((p) => p.label === c.label);
    if (t) {
      out.push(`    sample test: ${t.status}${t.reasons.length ? ` - ${t.reasons[0]}` : ""}`);
      const bad = t.samples.find((s) => s.issues.length);
      if (bad) out.push(`      ${bad.label}: ${bad.issues.map((i) => `${i.path} ${i.message}`).join("; ")}`, ...bad.json.split("\n").map((l) => `      | ${l}`));
      if (t.disagrees) out.push(`      ${t.disagrees}`);
    }
  }
  return out.join("\n");
}

export async function runCli(argv: string[]): Promise<CliResult> {
  const flags = new Set(argv.filter((a) => a.startsWith("--") && !a.includes("=")));
  const takesValue = new Set(["--proposals"]);
  const args: string[] = [];
  let proposals: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (takesValue.has(a)) { proposals = argv[++i]; continue; }
    if (!a.startsWith("--")) args.push(a);
  }
  const known = new Set(["--json", "--test", "--proposals", "--fail-on-mismatch", "--help"]);
  const unknown = [...flags].find((f) => !known.has(f));
  if (flags.has("--help") || !args.length) return { code: flags.has("--help") ? 0 : 2, out: flags.has("--help") ? USAGE : "", err: flags.has("--help") ? "" : USAGE };
  if (unknown) return { code: 2, out: "", err: `Unknown option ${unknown}.\n${USAGE}` };
  const cmd = args[0] === "scan" || args[0] === "pair" ? args.shift()! : args.length > 1 ? "pair" : "scan";
  if (!args.length || (cmd === "scan" && args.length !== 1) || (cmd === "pair" && args.length < 2)) return { code: 2, out: "", err: USAGE };
  if (args.length > 6) return { code: 2, out: "", err: "At most 6 folders at a time." };

  const used = new Set<string>();
  const scans: (RepoScan & { scan: ScanContracts; files: number })[] = [];
  for (const spec of args) {
    const r = await scanDir(spec, used);
    if (typeof r === "string") return { code: 2, out: "", err: r };
    scans.push(r);
  }

  let proposed: Awaited<ReturnType<typeof applyProposals>> | undefined;
  if (proposals) {
    let raw: unknown;
    try { raw = JSON.parse(await readFile(path.resolve(proposals), "utf8")); } catch { return { code: 2, out: "", err: `${proposals} is not readable JSON.` }; }
    proposed = await applyProposals(scans, raw);
  }

  if (cmd === "scan") {
    const r = scans[0];
    return { code: 0, out: flags.has("--json") ? JSON.stringify({ repo: r.repo, ...r.scan, ...(proposed ? { proposals: proposed } : {}) }, null, 2) : scanText(r) + proposalText(proposed), err: "" };
  }

  const { handoffs, unmatched } = pairHandoffs(scans.map((s) => ({ repo: s.repo, blocks: s.blocks })));
  const tests = flags.has("--test") ? new Map(handoffs.map((h) => [h.id, handoffTest(h)])) : undefined;
  const mismatch = handoffs.some((h) => h.verdict === "mismatch");
  const code = flags.has("--fail-on-mismatch") && mismatch ? 1 : 0;
  if (flags.has("--json")) return { code, out: JSON.stringify({ handoffs, unmatched, ...(tests ? { tests: [...tests.values()] } : {}), ...(proposed ? { proposals: proposed } : {}) }, null, 2), err: "" };

  const count = (v: string) => handoffs.filter((h) => h.verdict === v).length;
  const out = [`${handoffs.length} handoffs between ${scans.map((s) => s.repo).join(", ")}: ${count("match")} match, ${count("compatible")} compatible, ${count("unknown")} not proven, ${count("mismatch")} mismatch. ${unmatched.length} blocks had no partner.`];
  for (const h of [...handoffs].sort((a, b) => ["mismatch", "unknown", "compatible", "match"].indexOf(a.verdict) - ["mismatch", "unknown", "compatible", "match"].indexOf(b.verdict))) out.push("", handoffText(h, tests?.get(h.id)));
  if (unmatched.length) { out.push("", "No partner found for:"); for (const u of unmatched.slice(0, 30)) out.push(`  ${u.repo}: ${u.block}  (${u.path}:${u.lines})  ${u.reason}`); }
  return { code, out: out.join("\n") + proposalText(proposed), err: "" };
}

function proposalText(p?: Awaited<ReturnType<typeof applyProposals>>): string {
  if (!p) return "";
  const out = ["", "", `Proposed shapes: ${p.applied.length} accepted (labelled inferred, never a match), ${p.rejected.length} rejected.`];
  for (const a of p.applied) out.push(`  accepted  ${a.repo}: ${a.key} ${a.part} (${a.side}) on ${a.blocks} block${a.blocks === 1 ? "" : "s"}`);
  for (const r of p.rejected) out.push(`  rejected  ${r.key} ${r.part}: ${r.reason}`);
  return out.join("\n");
}
