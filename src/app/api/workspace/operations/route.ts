import { withSetCookie } from "@/lib/auth/viewer";
import { operations, type ServiceOps } from "@/lib/ops/operations";
import { appOperations } from "@/lib/ops/workspaceOps";
import { persist } from "@/lib/persist";
import { loadWorkspace } from "@/lib/workspace/load";

const HOUR = 3_600_000;

/**
 * Operating numbers per application of a workspace: users now, traffic, errors, speed. A repository the viewer cannot read is
 * never queried, so its numbers cannot leak: it appears only as "restricted".
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const w = await loadWorkspace(req, url.searchParams.get("home"));
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const hours = Math.min(168, Math.max(1, Math.round(Number(url.searchParams.get("hours")) || 24)));
  const now = Date.now();
  const store = persist();
  const byRepo: Record<string, ServiceOps[]> = {};
  const readable = [...new Set(w.view.apps.flatMap((a) => a.repos).filter((r) => r.status === "ok" || r.status === "not-scanned").map((r) => r.repo))];
  await Promise.all(readable.map(async (repo) => { byRepo[repo] = operations(await store.getBuckets(repo, now - hours * HOUR), now, hours); }));
  return withSetCookie(Response.json({ name: w.view.name, home: w.view.home, apps: appOperations(w.view, byRepo), hidden: w.view.hidden, partial: w.view.partial, hours, at: now }), w.setCookie);
}
