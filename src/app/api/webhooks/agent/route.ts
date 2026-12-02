import { z } from "zod";
import { tokenFor } from "@/lib/github/app";
import { poke } from "@/lib/github/bus";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { buildTriageEvent } from "@/lib/security/activity";
import { matchAgentToken } from "@/lib/security/agentToken";
import { runIncrementalScan } from "@/lib/security/incremental";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

// generous enough for an incremental scan's clone + re-analyze of a small diff, same budget as the GitHub webhook
export const maxDuration = 100;

const MAX_PATHS = 500;
const Path = z.string().trim().min(1).max(500);
const Body = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{40}$/, "sha must be a 40-character commit hash"),
  agent: z.string().trim().min(1).max(60),
  files: z.strictObject({
    added: z.array(Path).max(MAX_PATHS),
    removed: z.array(Path).max(MAX_PATHS),
    modified: z.array(Path).max(MAX_PATHS),
  }),
});

const err = (error: string, status: number) => Response.json({ error }, { status });
const REFUSED = "Invalid or missing token.";

/**
 * Z5: a narrow, authenticated alternative to the GitHub webhook (`/api/webhooks/github`) for an agent platform or
 * local workflow that never opens a GitHub PR: "this ran against repo X, here is what changed." Authenticated with
 * a maintainer-issued, revocable bearer token (`/api/agent-tokens`), never a GitHub signature, because there is no
 * GitHub delivery to verify here. Same order as every other bearer-token endpoint in this app (X9's `ci-plan`):
 * the repo comes from the query string and the token is checked BEFORE the body is even parsed, so an unauthenticated
 * caller learns nothing from body-shape errors either. A wrong token, a missing one and a revoked one all get the
 * exact same 401 and message - this endpoint never confirms whether a repo has any live token at all, let alone
 * which one almost matched. The token itself is never logged or echoed back in any response.
 * Downstream, this is the SAME incremental pipeline Y1's own webhook uses (`runIncrementalScan`), persisted as the
 * repo's current findings exactly like a push would be - there is no speculative "PR" concept here, since the
 * change already happened for real against the repo the caller named.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.agentWebhook);
  if (!rl.ok) return tooMany(rl);

  let repo: string;
  try { const r = parseRepo(new URL(req.url).searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) {
    return err((e as Error).message, 400);
  }

  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const store = persist();
  const matched = bearer ? matchAgentToken(await store.listAgentTokens(repo), bearer) : null;
  if (!matched) return err(REFUSED, 401);

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Name a 40-character sha, an agent, and files.added/removed/modified.", 400);

  const touched = parsed.data.files.added.length + parsed.data.files.removed.length + parsed.data.files.modified.length;
  let incremental: { ran: boolean; error?: string } = { ran: false };
  try {
    if (touched) {
      const token = await tokenFor(repo);
      const result = await runIncrementalScan({ repo, sha: parsed.data.sha, token, files: parsed.data.files });
      incremental = { ran: !!result };
      if (result) {
        await store.putTriageEvent(repo, buildTriageEvent({ kind: "push", agent: { name: parsed.data.agent, confidence: "high" }, source: "agent-webhook" }, result));
        poke(repo);
      }
    }
  } catch (e) { incremental = { ran: false, error: e instanceof Error ? e.message : "The incremental scan failed." }; }

  return Response.json({ ok: true, repo, incremental }, { status: 202 });
}
