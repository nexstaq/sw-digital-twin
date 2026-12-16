import { authorizeRepo } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { recordingsFor } from "@/lib/live/recorder";
import { metaOf } from "@/lib/live/recording";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

const err = (error: string, status: number) => Response.json({ error }, { status });

/**
 * Phase 4: recorded build sessions. Maintainers only (push access), the same rule as the live stream, since the paths of
 * in-progress work are as sensitive as findings. `?repo=` lists them (no events); `?repo=&id=` returns one with its events.
 */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.stream);
  if (!rl.ok) return tooMany(rl);
  const q = new URL(req.url).searchParams;
  let repo: string;
  try { const r = parseRepo(q.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return err((e as Error).message, 400); }
  const authz = await authorizeRepo(req, repo, { need: "push" });
  if (!authz.ok) return err(authz.message, authz.status);
  const all = await recordingsFor(repo);
  const id = q.get("id");
  if (!id) return Response.json({ recordings: all.map(metaOf) });
  const one = all.find((r) => r.id === id);
  return one ? Response.json({ recording: one }) : err("No such recording.", 404);
}
