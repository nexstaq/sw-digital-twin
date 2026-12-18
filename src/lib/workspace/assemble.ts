import type { TwinGraph } from "@/lib/graph/types";
import { refId, type Workspace } from "./types";

/** What a viewer may be told about one repository of a workspace. Anything they cannot read is "restricted" and carries no data. */
export type RepoStatus = "ok" | "restricted" | "not-scanned" | "error";
export interface RepoView {
  repo: string;
  status: RepoStatus;
  /** only when status is "ok" */
  commit?: string;
  blocks?: { ref: string; label: string; role?: string; layer?: string; level: number }[];
  roles?: Record<string, number>;
}
export interface AppView { id: string; name: string; owner?: string; criticality: 1 | 2 | 3; environments: { name: string; url?: string }[]; repos: RepoView[] }
export interface WorkspaceView { name: string; home: string; apps: AppView[]; hidden: number; partial: boolean }

export interface AssembleDeps {
  /** can THIS viewer read the repository's map? Decided by the same check every other view uses. */
  canRead(repo: string): Promise<boolean>;
  /** the latest stored map, or null if the repo was never scanned */
  latest(repo: string): Promise<{ graph: TwinGraph; sha: string } | null>;
}

const TOP = 40;

/**
 * Builds the workspace as one viewer may see it. A repository they cannot read appears as "restricted" with no blocks, counts or
 * commit, and nothing computed from it reaches them. One repository failing never fails the others (partial result).
 */
export async function assemble(ws: Workspace, home: string, deps: AssembleDeps): Promise<WorkspaceView> {
  const repos = [...new Set(ws.apps.flatMap((a) => a.repos))];
  const views = new Map<string, RepoView>();
  await Promise.all(repos.map(async (repo): Promise<void> => {
    try {
      if (!(await deps.canRead(repo))) { views.set(repo, { repo, status: "restricted" }); return; }
      const snap = await deps.latest(repo);
      if (!snap) { views.set(repo, { repo, status: "not-scanned" }); return; }
      const roles: Record<string, number> = {};
      for (const n of snap.graph.nodes) if (n.level <= 1 && n.role) roles[n.role] = (roles[n.role] ?? 0) + 1;
      views.set(repo, {
        repo, status: "ok", commit: snap.sha, roles,
        blocks: snap.graph.nodes.filter((n) => n.level === 0).slice(0, TOP).map((n) => ({ ref: refId(repo, n.id), label: n.label, role: n.role, layer: n.layer, level: n.level })),
      });
    } catch { views.set(repo, { repo, status: "error" }); }
  }));
  const apps: AppView[] = ws.apps.map((a) => ({ id: a.id, name: a.name, owner: a.owner, criticality: a.criticality, environments: a.environments, repos: a.repos.map((r) => views.get(r)!) }));
  const all = [...views.values()];
  return { name: ws.name, home, apps, hidden: all.filter((v) => v.status === "restricted").length, partial: all.some((v) => v.status !== "ok") };
}
