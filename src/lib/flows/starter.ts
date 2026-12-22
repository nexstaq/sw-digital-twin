import type { TwinGraph, TwinNode } from "@/lib/graph/types";

/**
 * A starting `.twin/flows.yml` built from the blocks on THIS map, for repositories where no flow could be traced. It only names
 * blocks that exist (declared flows are checked against the map), and it is a draft: the person decides which paths matter and
 * whether the order is right. Nothing here claims a route really calls the data store.
 */
const q = (s: string) => JSON.stringify(s); // a JSON string is a valid double-quoted YAML scalar
const rootOf = (g: TwinGraph, n: TwinNode): TwinNode => {
  const by = new Map(g.nodes.map((x) => [x.id, x]));
  let cur = n;
  for (let i = 0; cur.parentId && by.has(cur.parentId) && i < 10; i++) cur = by.get(cur.parentId)!;
  return cur;
};

export function starterFlows(g: TwinGraph): { yaml: string; suggestions: number } {
  const header = "# .twin/flows.yml: name a path through your system. Every name must match a block on the map.\n# Edit the order, delete what does not matter, add your own.\nflows:\n";
  const routes = g.nodes.filter((n) => n.kind === "endpoint" && n.role === "api" && !/\(\d+ routes\)/.test(n.label));
  const stores = g.nodes.filter((n) => n.kind === "datastore" && n.parentId);
  const outside = g.nodes.filter((n) => n.kind === "external" && n.parentId && !/webhook senders/i.test(n.label));
  const target = stores[0] ?? outside[0];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of routes) {
    if (out.length >= 3) break;
    const svc = rootOf(g, r);
    if (svc.id === r.id || seen.has(r.label)) continue;
    seen.add(r.label);
    const steps = [r.label, svc.label, ...(target ? [target.label] : [])];
    out.push(`  - name: ${q(r.label)}\n    steps: [${steps.map(q).join(", ")}]\n`);
  }
  if (!out.length) {
    const svc = g.nodes.find((n) => n.kind === "service" && !n.parentId);
    if (svc && target) out.push(`  - name: ${q(`${svc.label} to ${target.label}`)}\n    steps: [${[svc.label, target.label].map(q).join(", ")}]\n`);
  }
  if (!out.length) return { yaml: `${header}  # no blocks to suggest yet: map the repository first, then name two or more of its blocks, for example\n  # - name: "Place an order"\n  #   steps: ["POST /api/orders", "shop", "PostgreSQL"]\n`, suggestions: 0 };
  return { yaml: header + out.join(""), suggestions: out.length };
}
