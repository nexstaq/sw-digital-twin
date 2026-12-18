import { withSetCookie } from "@/lib/auth/viewer";
import { loadWorkspace } from "@/lib/workspace/load";

/**
 * The workspace a "home" repository declares in .twin/workspace.yml, as THIS viewer may see it (see loadWorkspace). Behind TWIN_WORKSPACES=1.
 */
export async function GET(req: Request) {
  const w = await loadWorkspace(req, new URL(req.url).searchParams.get("home"));
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  return withSetCookie(Response.json(w.view), w.setCookie);
}
