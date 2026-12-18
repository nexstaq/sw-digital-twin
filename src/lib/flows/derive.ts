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

export function deriveFlows(g: TwinGraph): Flow[] {
  const ps = parts(g);
  const out: Flow[] = [];
  const downstream = (file: string, from: string, skip: string[]) =>
    ps.filter((p) => p.from === from && !skip.includes(p.to) && inFile(p.evidence, file))
      .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));

  // entry points: routes (api) whose own file shows what they touch
  for (const n of g.nodes) {
    if (n.kind !== "endpoint" || n.role !== "api" || /\(\d+ routes\)/.test(n.label)) continue;
    const file = n.evidence[0]?.path;
    const svc = rootOf(g, n.id);
    if (!file || !svc) continue;
    const next = downstream(file, svc.id, []);
    if (!next.length) continue;
    out.push({
      id: `flow:${n.id}`, name: n.label, trigger: n.label, source: "static",
      steps: [
        { nodeId: n.id, evidence: n.evidence.slice(0, 1), confidence: "high" },
        { nodeId: svc.id, label: "handled by", evidence: n.evidence.slice(0, 1), confidence: "high" },
        ...next.map((p) => ({ nodeId: p.to, label: p.label ?? p.kind, evidence: (p.evidence ?? []).filter((e) => e.path === file).slice(0, 2), confidence: "high" as const, inferred: p.inferred || undefined })),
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
    const next = downstream(file, svc.id, [p.from]);
    if (!next.length) continue;
    const isHook = p.label === "webhook";
    out.push({
      id: `flow:${p.from}>${p.to}:${file}`, name: isHook ? `Webhook received (${file})` : `${inbound.label}: ${p.label ?? "consumed"}`,
      trigger: isHook ? "a webhook call" : inbound.label, source: "static",
      steps: [
        { nodeId: inbound.id, evidence: p.evidence.slice(0, 1), confidence: "high" },
        { nodeId: svc.id, label: p.label ?? "event", evidence: p.evidence.slice(0, 1), confidence: "high" },
        ...next.map((q) => ({ nodeId: q.to, label: q.label ?? q.kind, evidence: (q.evidence ?? []).filter((e) => e.path === file).slice(0, 2), confidence: "high" as const, inferred: q.inferred || undefined })),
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

/** Everything a scan attaches: declared flows first (they override), then derived ones that do not start where a declared one does. */
export async function flowsFor(g: TwinGraph, read: (p: string) => Promise<string | null>): Promise<{ flows: Flow[]; warnings: string[] }> {
  const text = await read(".twin/flows.yml");
  const decl = text ? declaredFlows(g, text) : { flows: [], errors: [] };
  // a declared flow replaces the derived one that starts at the same place
  const have = new Set(decl.flows.map((f) => f.steps[0].nodeId));
  return { flows: [...decl.flows, ...deriveFlows(g).filter((f) => !have.has(f.steps[0].nodeId))].slice(0, 60), warnings: decl.errors };
}
