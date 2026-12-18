import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { operations } from "@/lib/ops/operations";
import { persist } from "@/lib/persist";

const HOUR = 3_600_000;

/** Operating numbers per service (users active now, traffic, errors, latency), from stored 5-minute rollups. Same access as the map. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  let repo: string;
  try { const r = parseRepo(url.searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
  const a = await authorizeRepo(req, repo, { view: "map" });
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status });
  const hours = Math.min(168, Math.max(1, Math.round(Number(url.searchParams.get("hours")) || 24)));
  const now = Date.now();
  const buckets = await persist().getBuckets(repo, now - hours * HOUR);
  return withSetCookie(Response.json({ services: operations(buckets, now, hours), hours, at: now }), a.setCookie);
}
