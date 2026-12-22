import { posix } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { Evidence, Flow, TwinEdge, TwinGraph, TwinNode } from "@/lib/graph/types";

/**
 * Flows. Two sources, both citing evidence:
 *  - static: an entry point (a route, a queue consumer, a webhook) plus the interactions found in that SAME file.
 *    Links are attributed to a package, not to one handler, so an interaction in another file is not claimed for the route.
 *  - declared: `.twin/flows.yml`, checked against the map. Unknown names are reported, never dropped.
 */
const MAX_STATIC = 12;
const order: Record<string, number> = { auth: 0, reads: 1, writes: 2, event: 3, publishes: 3, http: 4, calls: 4 };

type Part = NonNullable<TwinEdge["parts"]>[number];
const parts = (g: TwinGraph): (Part & { edgeId: string })[] =>
  g.edges.flatMap((e) => (e.parts ?? [{ from: e.from, to: e.to, kind: e.kind, label: e.label, evidence: e.evidence, inferred: e.inferred, reason: e.reason }]).map((p) => ({ ...p, edgeId: e.id })));

const rootOf = (g: TwinGraph, id: string): TwinNode | undefined => {
  const by = new Map(g.nodes.map((n) => [n.id, n]));
  let cur = by.get(id);
  for (let i = 0; cur?.parentId && i < 10; i++) cur = by.get(cur.parentId);
  return cur;
};
const inFile = (ev: Evidence[] | undefined, file: string) => !!ev?.some((e) => e.path === file);
const inAny = (ev: Evidence[] | undefined, files: string[]) => !!ev?.some((e) => files.includes(e.path));

/** What a step says about where it was found when it is not the entry point's own file. */
const via = (label: string, ev: Evidence[] | undefined, files: string[]) => `${label} · via ${(ev ?? []).find((e) => files.includes(e.path))?.path ?? "an imported file"}`;

/**
 * `reach` maps an entry file to the local files it imports (up to two hops, see importReach). It is used only when the entry's OWN file
 * shows nothing: real handlers usually call into libraries, so without it most apps would have no flows. Such steps are "medium" and say
 * which file they came from, because an import is not proof the handler calls that code.
 */
export function deriveFlows(g: TwinGraph, reach?: Map<string, string[]>): Flow[] {
  const ps = parts(g);
  const out: Flow[] = [];
  const downstream = (file: string, from: string, skip: string[]) =>
    ps.filter((p) => p.from === from && !skip.includes(p.to) && inFile(p.evidence, file))
      .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  const downstreamVia = (file: string, from: string, skip: string[]) => {
    const files = reach?.get(file) ?? [];
    return files.length ? ps.filter((p) => p.from === from && !skip.includes(p.to) && inAny(p.evidence, files)).sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9)) : [];
  };

  // entry points: routes (api) whose own file shows what they touch
  for (const n of g.nodes) {
    if (n.kind !== "endpoint" || n.role !== "api" || /\(\d+ routes\)/.test(n.label)) continue;
    const file = n.evidence[0]?.path;
    const svc = rootOf(g, n.id);
    if (!file || !svc) continue;
    let next = downstream(file, svc.id, []);
    const files = [file];
    let direct = true;
    if (!next.length) { next = downstreamVia(file, svc.id, []); files.push(...(reach?.get(file) ?? [])); direct = false; }
    if (!next.length) continue;
    out.push({
      id: `flow:${n.id}`, name: n.label, trigger: n.label, source: "static",
      steps: [
        { nodeId: n.id, evidence: n.evidence.slice(0, 1), confidence: "high" },
        { nodeId: svc.id, label: "handled by", evidence: n.evidence.slice(0, 1), confidence: "high" },
        ...next.map((p) => ({
          nodeId: p.to, label: direct ? p.label ?? p.kind : via(p.label ?? p.kind, p.evidence, files),
          evidence: (p.evidence ?? []).filter((e) => files.includes(e.path)).slice(0, 2),
          confidence: direct ? "high" as const : "medium" as const, inferred: p.inferred || undefined,
        })),
      ],
    });
  }

  // webhooks and queue consumers: an inbound event link whose file also makes calls
  for (const p of ps) {
    if (p.kind !== "event" || !p.evidence?.length) continue;
    const inbound = g.nodes.find((n) => n.id === p.from);
    const svc = g.nodes.find((n) => n.id === p.to);
    if (!inbound || !svc) continue;
    const file = p.evidence[0].path;
    let next = downstream(file, svc.id, [p.from]);
    const files = [file];
    let direct = true;
    if (!next.length) { next = downstreamVia(file, svc.id, [p.from]); files.push(...(reach?.get(file) ?? [])); direct = false; }
    if (!next.length) continue;
    const isHook = p.label === "webhook";
    out.push({
      id: `flow:${p.from}>${p.to}:${file}`, name: isHook ? `Webhook received (${file})` : `${inbound.label}: ${p.label ?? "consumed"}`,
      trigger: isHook ? "a webhook call" : inbound.label, source: "static",
      steps: [
        { nodeId: inbound.id, evidence: p.evidence.slice(0, 1), confidence: "high" },
        { nodeId: svc.id, label: p.label ?? "event", evidence: p.evidence.slice(0, 1), confidence: "high" },
        ...next.map((q) => ({
          nodeId: q.to, label: direct ? q.label ?? q.kind : via(q.label ?? q.kind, q.evidence, files),
          evidence: (q.evidence ?? []).filter((e) => files.includes(e.path)).slice(0, 2),
          confidence: direct ? "high" as const : "medium" as const, inferred: q.inferred || undefined,
        })),
      ],
    });
  }

  const seen = new Set<string>();
  return out
    .filter((f) => { const k = f.steps.map((s) => s.nodeId).join(">"); return seen.has(k) ? false : (seen.add(k), true); })
    .sort((a, b) => b.steps.length - a.steps.length || a.name.localeCompare(b.name))
    .slice(0, MAX_STATIC);
}

const Declared = z.object({
  flows: z.array(z.object({
    name: z.string().min(1).max(120),
    trigger: z.string().max(120).optional(),
    steps: z.array(z.string().min(1).max(120)).min(2).max(20),
  })).max(40),
});

/** `.twin/flows.yml` -> flows resolved against the map. Names are matched by label, plain-English name or id, ignoring case. */
export function declaredFlows(g: TwinGraph, text: string): { flows: Flow[]; errors: string[] } {
  let doc: z.infer<typeof Declared>;
  try {
    const r = Declared.safeParse(parse(text));
    if (!r.success) return { flows: [], errors: [`.twin/flows.yml: ${r.error.issues[0]?.path.join(".") || "file"}: ${r.error.issues[0]?.message}`] };
    doc = r.data;
  } catch (e) { return { flows: [], errors: [`.twin/flows.yml is not valid YAML: ${e instanceof Error ? e.message.split("\n")[0] : "parse error"}`] }; }

  const norm = (s: string) => s.trim().toLowerCase();
  const find = (name: string) => g.nodes.find((n) => norm(n.label) === norm(name) || norm(n.narrative?.name ?? "") === norm(name) || norm(n.id) === norm(name))
    ?? g.nodes.find((n) => norm(n.label).includes(norm(name)) && n.level <= 1);
  const ps = parts(g);
  const errors: string[] = [];
  const flows: Flow[] = [];
  doc.flows.forEach((f, i) => {
    const problems: string[] = [];
    const steps: Flow["steps"] = [];
    f.steps.forEach((name, k) => {
      const n = find(name);
      if (!n) { problems.push(`No component is called "${name}".`); return; }
      const prev = steps.at(-1);
      const link = prev && ps.find((p) => (p.from === prev.nodeId && p.to === n.id) || (p.from === n.id && p.to === prev.nodeId));
      // a route and the service that contains it need no link: being inside it is the connection
      const prevNode = prev && g.nodes.find((x) => x.id === prev.nodeId);
      const contained = !!prevNode && (rootOf(g, n.id)?.id === prevNode.id || rootOf(g, prevNode.id)?.id === n.id);
      if (prev && !link && !contained) problems.push(`No link is known between "${g.nodes.find((x) => x.id === prev.nodeId)?.label}" and "${n.label}" (declared by hand).`);
      steps.push({ nodeId: n.id, label: link?.label ?? (contained ? "handled by" : k ? "declared" : undefined), evidence: link?.evidence?.slice(0, 2) ?? n.evidence.slice(0, 1), confidence: k === 0 || link || contained ? "high" : "low", inferred: link?.inferred || undefined });
    });
    for (const p of problems) errors.push(`Flow "${f.name}": ${p}`);
    if (steps.length < 2) { errors.push(`Flow "${f.name}": fewer than two steps match a component, so it is not shown.`); return; }
    flows.push({ id: `declared:${i}`, name: f.name, trigger: f.trigger ?? "declared", source: "declared", steps, problems: problems.length ? problems : undefined });
  });
  return { flows, errors };
}

const EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts"];
const SPEC = /(?:import|export)\s[^'"`;]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)|import\(\s*["']([^"']+)["']\s*\)/g;
const MAX_ENTRIES = 40, MAX_REACH = 20, MAX_READS = 400, HOPS = 2;

/**
 * For each entry file (a route or an event consumer), the local files it imports, up to two hops. Only relative paths and the
 * "@/" -> "src/" alias are followed; packages are not. Bounded in entries, files per entry and total reads.
 */
export async function importReach(g: TwinGraph, read: (p: string) => Promise<string | null>): Promise<Map<string, string[]>> {
  const entries = new Set<string>();
  for (const n of g.nodes) if (n.kind === "endpoint" && n.role === "api" && n.evidence[0]?.path) entries.add(n.evidence[0].path);
  for (const p of parts(g)) if (p.kind === "event" && p.evidence?.[0]?.path) entries.add(p.evidence[0].path);
  const text = new Map<string, string | null>();
  let reads = 0;
  const get = async (f: string) => {
    if (text.has(f)) return text.get(f)!;
    if (reads >= MAX_READS) return null;
    reads++;
    const t = await read(f).catch(() => null);
    text.set(f, t);
    return t;
  };
  const resolve = async (from: string, spec: string): Promise<string | null> => {
    const bases = spec.startsWith(".") ? [posix.normalize(posix.join(posix.dirname(from), spec))] : spec.startsWith("@/") ? [`src/${spec.slice(2)}`, spec.slice(2)] : [];
    for (const base of bases) {
      if (base.startsWith("..") || base.startsWith("/") || base.includes("\0")) continue; // never leave the repository
      const hasExt = EXT.some((e) => base.endsWith(e));
      for (const cand of hasExt ? [base] : [...EXT.map((e) => base + e), ...EXT.map((e) => `${base}/index${e}`)]) if ((await get(cand)) !== null) return cand;
    }
    return null;
  };
  const out = new Map<string, string[]>();
  for (const entry of [...entries].slice(0, MAX_ENTRIES)) {
    const seen = new Set<string>([entry]);
    let frontier = [entry];
    for (let hop = 0; hop < HOPS && frontier.length; hop++) {
      const next: string[] = [];
      for (const f of frontier) {
        const src = await get(f);
        if (!src) continue;
        for (const m of src.matchAll(SPEC)) {
          const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
          const r = spec ? await resolve(f, spec) : null;
          if (r && !seen.has(r) && seen.size <= MAX_REACH) { seen.add(r); next.push(r); }
        }
      }
      frontier = next;
    }
    seen.delete(entry);
    if (seen.size) out.set(entry, [...seen]);
  }
  // A file nearly every entry reaches (persistence, auth, a shared client) says nothing about THIS flow: showing it would make every
  // route "write to the database and call GitHub". Drop files reached from a quarter of the entries or more.
  const count = new Map<string, number>();
  for (const files of out.values()) for (const f of files) count.set(f, (count.get(f) ?? 0) + 1);
  const hub = Math.max(3, Math.ceil(out.size * 0.25));
  for (const [entry, files] of out) {
    const kept = files.filter((f) => (count.get(f) ?? 0) < hub);
    if (kept.length) out.set(entry, kept); else out.delete(entry);
  }
  return out;
}

/** Everything a scan attaches: declared flows first (they override), then derived ones that do not start where a declared one does. */
export async function flowsFor(g: TwinGraph, read: (p: string) => Promise<string | null>): Promise<{ flows: Flow[]; warnings: string[] }> {
  const text = await read(".twin/flows.yml");
  const decl = text ? declaredFlows(g, text) : { flows: [], errors: [] };
  // a declared flow replaces the derived one that starts at the same place
  const have = new Set(decl.flows.map((f) => f.steps[0].nodeId));
  const reach = g.edges.length ? await importReach(g, read) : undefined;
  return { flows: [...decl.flows, ...deriveFlows(g, reach).filter((f) => !have.has(f.steps[0].nodeId))].slice(0, 60), warnings: decl.errors };
}
