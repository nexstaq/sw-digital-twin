import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { assemble } from "@/lib/workspace/assemble";
import { workspacesEnabled } from "@/lib/workspace/types";

const slug = (raw: string | null) => { const r = parseRepo(raw ?? ""); return `${r.owner}/${r.name}`.toLowerCase(); };

/**
 * The workspace a "home" repository declares in .twin/workspace.yml, as THIS viewer may see it: every repository is checked with
 * the same access rule as its own map, and one the viewer cannot read comes back as "restricted" with no data. Behind TWIN_WORKSPACES=1.
 */
export async function GET(req: Request) {
  if (!workspacesEnabled()) return Response.json({ error: "Workspaces are not switched on." }, { status: 404 });
  let home: string;
  try { home = slug(new URL(req.url).searchParams.get("home")); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
  const a = await authorizeRepo(req, home, { view: "map" });
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status });

  const store = persist();
  const homeSnaps = await store.listSnapshots(home);
  const last = homeSnaps.at(-1);
  const homeGraph = last ? (await store.getSnapshot(home, last.sha))?.graph : undefined;
  if (!homeGraph?.workspace) return Response.json({ error: "This repository has no workspace. Add .twin/workspace.yml and scan it again." }, { status: 404 });

  const view = await assemble(homeGraph.workspace, home, {
    canRead: async (repo) => repo === home || (await authorizeRepo(req, repo, { view: "map" })).ok,
    latest: async (repo) => {
      const snaps = await store.listSnapshots(repo);
      const s = snaps.at(-1);
      const snap = s ? await store.getSnapshot(repo, s.sha) : null;
      return snap ? { graph: snap.graph, sha: snap.sha } : null;
    },
  });
  return withSetCookie(Response.json(view), a.setCookie);
}
