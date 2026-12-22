import { authorizeRepo } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { assemble, type WorkspaceView } from "./assemble";
import { workspacesEnabled, type Workspace } from "./types";

export type Loaded = { ok: true; view: WorkspaceView; declaration: Workspace; setCookie?: string } | { ok: false; status: number; message: string };

/**
 * The workspace a home repository declares, as THIS request's viewer may see it. Every repository is checked with the same rule as
 * its own map (`authorizeRepo`, view "map"); one the viewer cannot read comes back "restricted" with no data. Shared by every
 * workspace route so none of them can see more than another.
 */
export async function loadWorkspace(req: Request, homeParam: string | null): Promise<Loaded> {
  if (!workspacesEnabled()) return { ok: false, status: 404, message: "Workspaces are not switched on." };
  let home: string;
  try { const r = parseRepo(homeParam ?? ""); home = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return { ok: false, status: 400, message: (e as Error).message }; }
  const a = await authorizeRepo(req, home, { view: "map" });
  if (!a.ok) return { ok: false, status: a.status, message: a.message };

  const store = persist();
  const last = (await store.listSnapshots(home)).at(-1);
  const homeGraph = last ? (await store.getSnapshot(home, last.sha))?.graph : undefined;
  if (!homeGraph?.workspace) return { ok: false, status: 404, message: "This repository has no workspace. Add .twin/workspace.yml and scan it again." };

  const view = await assemble(homeGraph.workspace, home, {
    canRead: async (repo) => repo === home || (await authorizeRepo(req, repo, { view: "map" })).ok,
    latest: async (repo) => {
      const s = (await store.listSnapshots(repo)).at(-1);
      const snap = s ? await store.getSnapshot(repo, s.sha) : null;
      return snap ? { graph: snap.graph, sha: snap.sha } : null;
    },
  });
  return { ok: true, view, declaration: homeGraph.workspace, setCookie: a.setCookie };
}
