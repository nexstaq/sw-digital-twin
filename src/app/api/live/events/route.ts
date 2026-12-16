import { poke } from "@/lib/github/bus";
import { parseRepo } from "@/lib/ingest/repo";
import { LiveEventInput, rosterFrom } from "@/lib/live/events";
import { noteSessionStart, noteWrite } from "@/lib/live/refresh";
import { record } from "@/lib/live/recorder";
import { persist } from "@/lib/persist";
import { matchAgentToken } from "@/lib/security/agentToken";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

const err = (error: string, status: number) => Response.json({ error }, { status });

/**
 * L0: one live agent event from a local Claude Code hook. Same credential and same order of checks as Z5's
 * `/api/webhooks/agent`: the repo comes from the query string, the maintainer-issued bearer token is checked BEFORE the
 * body is parsed, and a wrong, missing or revoked token all get the identical 401. Nothing here triggers a scan or
 * touches stored findings; the event only goes into the in-memory live log.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.liveIngest);
  if (!rl.ok) return tooMany(rl);
  let repo: string;
  try { const r = parseRepo(new URL(req.url).searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) {
    return err((e as Error).message, 400);
  }
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!bearer || !matchAgentToken(await persist().listAgentTokens(repo), bearer)) return err("Invalid or missing token.", 401);

  const parsed = LiveEventInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Send { session, kind, agent?, agentId?, tool?, op?, path? }.", 400);
  const ev = parsed.data;
  // L1 (local mode only; both are no-ops otherwise): decide BEFORE logging the event whether another session is mid-flight
  const store = persist();
  const othersActive = ev.kind === "session_start" && rosterFrom(await store.listLive(repo)).some((r) => r.session !== ev.session && r.state !== "done");
  const logged = await store.appendLive(repo, ev); // B2: shared across server instances when Postgres is configured
  poke(`live:${repo}`); // wakes this instance's open streams at once; other instances pick it up on their next poll
  record(repo, logged); // Phase 4: every event also goes into its session's recording
  if (ev.kind === "session_start") noteSessionStart(repo, othersActive);
  else if (ev.kind === "tool" && (ev.op === "write" || ev.op === "edit")) noteWrite(repo);
  else if (ev.kind === "tool" && ev.op === "run") noteWrite(repo, "shell");
  return Response.json({ ok: true }, { status: 202 });
}
