import type { WorkspaceView } from "@/lib/workspace/assemble";
import type { ServiceOps } from "./operations";

export interface AppOps {
  id: string;
  name: string;
  owner?: string;
  criticality: 1 | 2 | 3;
  environments: { name: string; url?: string }[];
  /** the highest user count any of its services reports now. Users are people of the APP, not of a service: adding the services' counts would count one person several times. null = no recent reading. */
  usersNow: number | null;
  usersPeak: number | null;
  /** all services together */
  requestsPerMin: number | null;
  /** errors over requests across the services, weighted by traffic */
  errorRate: number | null;
  /** the slowest service */
  p95Ms: number | null;
  services: (ServiceOps & { repo: string })[];
  repos: { repo: string; status: string }[];
}

const sum = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
const maxOf = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? Math.max(...v) : null; };

/**
 * Per application, from the services each of its repositories reports (the repository named in the telemetry's x-twin-repo header is the
 * attribution, so no guessing from names). `byRepo` must contain only repositories the viewer may read; a restricted one has no entry,
 * so nothing from it can reach them.
 */
export function appOperations(view: WorkspaceView, byRepo: Record<string, ServiceOps[]>): AppOps[] {
  return view.apps.map((a) => {
    const services = a.repos.flatMap((r) => (byRepo[r.repo] ?? []).map((s) => ({ ...s, repo: r.repo })));
    const withReq = services.filter((s) => s.requestsPerMin !== null);
    const total = sum(withReq.map((s) => s.requestsPerMin));
    const errors = sum(withReq.map((s) => (s.requestsPerMin ?? 0) * (s.errorRate ?? 0)));
    return {
      id: a.id, name: a.name, owner: a.owner, criticality: a.criticality, environments: a.environments,
      usersNow: maxOf(services.map((s) => s.usersNow)),
      usersPeak: maxOf(services.map((s) => s.usersPeak)),
      requestsPerMin: total,
      errorRate: total && total > 0 ? Math.min(1, (errors ?? 0) / total) : total === 0 ? 0 : null,
      p95Ms: maxOf(services.map((s) => s.p95Ms)),
      services,
      repos: a.repos.map((r) => ({ repo: r.repo, status: r.status })),
    };
  });
}
