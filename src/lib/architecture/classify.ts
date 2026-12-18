import type { TwinGraph, TwinNode } from "@/lib/graph/types";
import type { z } from "zod";
import type { BoundarySchema, LayerSchema, RoleSchema } from "@/lib/graph/schemas";

export type Role = z.infer<typeof RoleSchema>;
export type Layer = z.infer<typeof LayerSchema>;
export type Boundary = z.infer<typeof BoundarySchema>;

export interface Placement { role: Role; layer: Layer; boundary: Boundary; reason: string; inferred: boolean }

/** Left-to-right order of the lanes in the Architecture lens. */
export const LAYER_ORDER: Layer[] = ["clients", "edge", "services", "workers", "data", "external", "delivery"];
export const LAYER_LABEL: Record<Layer, string> = {
  clients: "Clients", edge: "Edge", services: "APIs & services", workers: "Workers & schedulers",
  data: "Data", external: "External services", delivery: "Delivery & infrastructure",
};
export const ROLE_LABEL: Record<Role, string> = {
  client: "Client", edge: "Edge", api: "API", service: "Service", worker: "Worker", scheduler: "Scheduler", datastore: "Data store",
  queue: "Queue", cache: "Cache", external: "External service", identity: "Identity provider", observability: "Observability",
  pipeline: "Pipeline", infra: "Infrastructure", unclassified: "Unclassified",
};

const LAYER_OF: Record<Role, Layer> = {
  client: "clients", edge: "edge", api: "services", service: "services", worker: "workers", scheduler: "workers",
  datastore: "data", queue: "data", cache: "data", external: "external", identity: "external", observability: "external",
  pipeline: "delivery", infra: "delivery", unclassified: "services",
};
const BOUNDARY_OF: Record<Role, Boundary> = {
  client: "public", edge: "public", api: "public", service: "internal", worker: "internal", scheduler: "internal",
  datastore: "internal", queue: "internal", cache: "internal", external: "third-party", identity: "third-party",
  observability: "third-party", pipeline: "internal", infra: "internal", unclassified: "internal",
};

/** The lane and trust boundary a role belongs to. */
export const placementOf = (role: Role) => ({ layer: LAYER_OF[role], boundary: BOUNDARY_OF[role] });

const place = (role: Role, reason: string, inferred = false): Placement => ({ role, layer: LAYER_OF[role], boundary: BOUNDARY_OF[role], reason, inferred });

const IDENTITY = /\b(clerk|auth\.?js|next-?auth|auth0|firebase|supabase|okta|cognito|keycloak)\b/i;
const OBSERVE = /\b(sentry|datadog|posthog|opentelemetry|analytics|grafana|new ?relic)\b/i;
const CACHE = /\b(redis|memcache|upstash|valkey)\b/i;
const WORKER = /\b(worker|consumer|job|queue|celery|sidekiq|bullmq?)\b/i;
const SCHEDULER = /\b(cron|schedul|nightly|timer)\b/i;
const CLIENT = /\b(mobile|expo|react-native|ios|android|storybook|ui|frontend|client|extension)\b/i;
const INFRA = /\b(vercel project|container image|docker|dockerfile|compose|kubernetes|k8s|helm|terraform|pulumi|cloudformation|serverless)\b/i;
const EDGE = /\b(gateway|proxy|nginx|traefik|cdn|ingress|load.?balancer|middleware)\b/i;

/**
 * Deterministic rules, first match wins. A rule that rests on a clear signal (a file or kind) is NOT inferred;
 * one that rests on a name only, or on nothing, is flagged `inferred` with its reason. docs/ARCHITECTURE.md lists them.
 */
export function classify(n: Pick<TwinNode, "id" | "kind" | "label" | "summary" | "evidence">): Placement {
  const text = `${n.label} ${n.evidence[0]?.path ?? ""}`;
  if (n.id === "cl:ci" || n.id.startsWith("wf:") || n.kind === "job") return place("pipeline", "A CI/CD workflow.");
  if (n.id === "cl:infra" || n.kind === "env") return place("infra", "Infrastructure definition (container, orchestration or cloud resource).");
  if (n.kind === "queue") return place("queue", "Message queue client found in code or config.");
  if (n.kind === "datastore") return CACHE.test(n.label) ? place("cache", "A cache or key-value store.") : place("datastore", "Database or storage client found in code or config.");
  if (n.id === "cl:data") return place("datastore", "Group of data stores and queues.");
  if (n.kind === "external" || n.id === "cl:external") {
    if (IDENTITY.test(n.label)) return place("identity", "An identity or sign-in provider.");
    if (OBSERVE.test(n.label)) return place("observability", "A monitoring or analytics provider.");
    return place("external", "A third-party service called from code.");
  }
  if (n.kind === "endpoint") {
    if (/^PAGE\b/.test(n.label)) return place("client", "A page rendered for a browser.");
    return place("api", "A route that receives requests.");
  }
  if (n.kind === "file") {
    if (SCHEDULER.test(text)) return place("scheduler", "An entry point named like a scheduled job.", true);
    if (WORKER.test(text)) return place("worker", "An entry point named like a background worker.", true);
    return place("service", "An application entry point.");
  }
  if (INFRA.test(n.label)) return place("infra", "Infrastructure or deployment definition, from its name.", true);
  // service or package: the name and path are the only signals, so the guess is flagged
  if (SCHEDULER.test(text)) return place("scheduler", "Named like a scheduled job.", true);
  if (WORKER.test(text)) return place("worker", "Named like a background worker.", true);
  if (EDGE.test(text)) return place("edge", "Named like a gateway or proxy.", true);
  if (CLIENT.test(text)) return place("client", "Named like a client application.", true);
  if (n.kind === "service") return place("service", "A deployable service found from its manifest.");
  return place("unclassified", "A package with no signal that says what role it plays.", true);
}

/** Adds role/layer/boundary to every node that has none. Never overwrites, never changes state, score or edges. */
export function annotate(graph: TwinGraph): TwinGraph {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      if (n.role) return n;
      let p = classify(n);
      // an unclassified child takes its parent's lane instead of floating in the services lane
      if (p.role === "unclassified" && n.parentId) {
        const par = byId.get(n.parentId);
        if (par) { const pp = classify(par); if (pp.role !== "unclassified") p = { ...pp, inferred: true, reason: `Inside ${par.label}: ${pp.reason}` }; }
      }
      return { ...n, role: p.role, layer: p.layer, boundary: p.boundary, inferred: p.inferred || undefined, roleReason: p.reason };
    }),
  };
}

/** Grid positions for the Architecture lens: one column per layer, tiles stacked inside it. */
export function laneLayout(nodes: Pick<TwinNode, "id" | "layer">[], tile: { w: number; h: number }, gap = { x: 90, y: 28 }, maxRows = 8) {
  const cols = LAYER_ORDER.filter((l) => nodes.some((n) => (n.layer ?? "services") === l));
  const count = new Map<Layer, number>();
  for (const n of nodes) count.set(n.layer ?? "services", (count.get(n.layer ?? "services") ?? 0) + 1);
  // a lane with many tiles wraps into side-by-side sub-columns instead of one tall strip
  const subCols = (l: Layer) => Math.max(1, Math.ceil((count.get(l) ?? 0) / maxRows));
  const x0 = new Map<Layer, number>();
  let x = 0;
  for (const l of cols) { x0.set(l, x); x += subCols(l) * (tile.w + 24) - 24 + gap.x; }
  const seen = new Map<Layer, number>();
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of nodes) {
    const l = n.layer ?? "services";
    const i = seen.get(l) ?? 0;
    seen.set(l, i + 1);
    const rowsInLane = Math.min(maxRows, count.get(l) ?? 1);
    pos.set(n.id, { x: x0.get(l)! + Math.floor(i / rowsInLane) * (tile.w + 24), y: (i % rowsInLane) * (tile.h + gap.y) });
  }
  return { pos, lanes: cols.map((l) => ({ layer: l, label: LAYER_LABEL[l], x: x0.get(l)! })) };
}
