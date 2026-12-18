import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { summarize } from "@/lib/flows/observed";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";

const HOUR = 3_600_000;

/**
 * Which links the telemetry has seen lately: totals per (service, data store | peer | route) over a window. Same access as the map.
 * Built from the stored 5-minute rollups; there are no spans behind it.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  let repo: string;
  try { const r = parseRepo(url.searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
  const a = await authorizeRepo(req, repo, { view: "map" });
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status });
  const hours = Math.min(168, Math.max(1, Number(url.searchParams.get("hours")) || 24));
  const now = Date.now();
  const store = persist();
  const [buckets, mappings] = await Promise.all([store.getBuckets(repo, now - hours * HOUR), store.getMappings(repo)]);
  // confirmed mappings are keyed "otlp:<service.name>" -> block id
  const services = Object.fromEntries(Object.entries(mappings).filter(([k]) => k.startsWith("otlp:")).map(([k, v]) => [k.slice(5), v]));
  const links = summarize(buckets.filter((b) => b.source === "otlp-edge"), now, hours * HOUR);
  return withSetCookie(Response.json({ links, services, hours, at: now }), a.setCookie);
}
