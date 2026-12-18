import type { Flow, TwinGraph, TwinNode } from "@/lib/graph/types";

/** One observed link, summed over a window. Built from the stored "otlp-edge" rollups; never a span. */
export interface ObservedLink { service: string; kind: "db" | "peer" | "route"; target: string; requests: number; errors: number; p95Ms?: number; lastTs: number }
export type StepState = "observed" | "not-seen" | "unknown";
export interface Observation { states: StepState[]; seen: number; total: number }

interface Bucket { key: string; ts: number; requests?: number; errors?: number; p95Ms?: number }
const WINDOW_MIN = 5;

/** rollups -> links over [now - windowMs, now]. Rates are per minute per 5-minute bucket, so a count is rate x 5. */
export function summarize(buckets: Bucket[], now: number, windowMs: number): ObservedLink[] {
  const out = new Map<string, ObservedLink>();
  for (const b of buckets) {
    if (b.ts < now - windowMs || b.ts > now) continue;
    const [service, kind, ...rest] = b.key.split("|");
    if (!service || (kind !== "db" && kind !== "peer" && kind !== "route") || !rest.length) continue;
    const target = rest.join("|");
    const k = `${service}|${kind}|${target}`;
    const cur = out.get(k) ?? { service, kind, target, requests: 0, errors: 0, lastTs: 0 };
    cur.requests += (b.requests ?? 0) * WINDOW_MIN;
    cur.errors += (b.errors ?? 0) * WINDOW_MIN;
    cur.p95Ms = Math.max(cur.p95Ms ?? 0, b.p95Ms ?? 0) || undefined;
    cur.lastTs = Math.max(cur.lastTs, b.ts);
    out.set(k, cur);
  }
  return [...out.values()];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** a route template with its parameters blanked, so /orders/[id], /orders/:id and /orders/{id} are the same route */
const template = (r: string) => r.toLowerCase().replace(/\[\.{0,3}\w+\]|:\w+|\{\w+\}/g, "*").replace(/\/+$/, "") || "/";

const DB_WORDS: Record<string, string[]> = {
  postgresql: ["postgres", "postgresql", "neon", "pg"], mysql: ["mysql", "mariadb"], mongodb: ["mongo"], redis: ["redis", "upstash", "valkey"],
  sqlite: ["sqlite"], elasticsearch: ["elastic"], dynamodb: ["dynamo"], cassandra: ["cassandra"], mssql: ["sqlserver", "mssql"],
};

function sameDb(system: string, n: TwinNode): boolean {
  const l = norm(n.label);
  return (DB_WORDS[norm(system)] ?? [norm(system)]).some((w) => l.includes(w));
}
function samePeer(target: string, n: TwinNode): boolean {
  const l = norm(n.label), t = norm(target);
  return !!t && !!l && (l === t || l.includes(t) || t.includes(l));
}
function sameRoute(target: string, n: TwinNode): boolean {
  const [m, ...p] = target.includes(" ") ? target.split(" ") : ["", target];
  const [nm, ...np] = n.label.split(" ");
  const path = p.join(" ");
  return template(np.join(" ")) === template(path) && (!m || nm === "ANY" || nm === "PAGE" || nm === m || nm === "API");
}

/**
 * Was each step of a flow seen in the telemetry? A step is "observed" when the data shows what the step stands for: the route
 * received traffic, the service sent any, the data store or external service was called. With NO telemetry at all the answer is
 * "unknown", never "not seen": silence from a repo that sends nothing proves nothing.
 *
 * `services` says which telemetry service.name stands for which block (the confirmed mappings); a service named like the block
 * also matches, ignoring case and punctuation.
 */
export function observeFlow(flow: Flow, graph: TwinGraph, links: ObservedLink[], services: Record<string, string> = {}): Observation {
  const total = flow.steps.length;
  if (!links.length) return { states: flow.steps.map(() => "unknown" as const), seen: 0, total };
  const by = new Map(graph.nodes.map((n) => [n.id, n]));
  const rootId = (id: string) => { let c = by.get(id); for (let i = 0; c?.parentId && i < 10; i++) c = by.get(c.parentId); return c?.id; };
  const isService = (svc: string, n: TwinNode) => services[svc] === n.id || norm(svc) === norm(n.label) || norm(svc) === norm(graph.repo.split("/")[1] ?? "");
  const states = flow.steps.map((st): StepState => {
    const n = by.get(st.nodeId);
    if (!n) return "not-seen";
    if (n.kind === "endpoint") return links.some((l) => l.kind === "route" && sameRoute(l.target, n)) ? "observed" : "not-seen";
    if (n.kind === "datastore" || n.kind === "queue") return links.some((l) => l.kind === "db" && sameDb(l.target, n)) ? "observed" : "not-seen";
    if (n.kind === "external") return links.some((l) => l.kind === "peer" && samePeer(l.target, n)) ? "observed" : "not-seen";
    const root = rootId(n.id);
    return links.some((l) => isService(l.service, n) || (root && services[l.service] === root)) ? "observed" : "not-seen";
  });
  return { states, seen: states.filter((s) => s === "observed").length, total };
}
