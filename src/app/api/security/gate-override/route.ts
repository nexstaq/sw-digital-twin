import { z } from "zod";
import { appOrigin } from "@/lib/auth/origin";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { tokenFor } from "@/lib/github/app";
import { upsertCheckRun, upsertPrComment } from "@/lib/github/checks";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

const NO_STORE = { "cache-control": "private, no-store" };
const err = (error: string, status: number) => Response.json({ error }, { status, headers: NO_STORE });
const Body = z.object({ repo: z.string().max(200), prNumber: z.number().int().positive(), sha: z.string().regex(/^[0-9a-f]{40}$/), reason: z.string().max(300).optional() });

/** Every recorded override for this repo, keyed by PR number: the Triage page's own feed cross-references these against a gate-blocked event, the same way it already does for an agent tag. */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.domains);
  if (!rl.ok) return tooMany(rl);
  let repo: string;
  try { const r = parseRepo(new URL(req.url).searchParams.get("repo") ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return err((e as Error).message, 400); }
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return err(a.message, a.status);
  return withSetCookie(Response.json({ overrides: await persist().getGateOverrides(repo) }, { headers: NO_STORE }), a.setCookie);
}

/**
 * A human's explicit say-so past the gate (Z1), for one PR's exact head sha: a later push (a new sha) needs a fresh
 * one. Logged as who, when, why, the same approval shape `approval: {approvedBy, approvedAt}` already used for a
 * run's authorisation (X9) - not a new mechanism. Immediately re-posts the check run and PR comment as resolved,
 * rather than leaving the PR failing until its next push.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return err("Bad request.", 400);
  let repo: string;
  try { const r = parseRepo(body.data.repo); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return err((e as Error).message, 400); }
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return err(a.message, a.status);

  const override = { sha: body.data.sha, approvedBy: a.login!, approvedAt: Date.now(), ...(body.data.reason ? { reason: body.data.reason } : {}) };
  await persist().putGateOverride(repo, body.data.prNumber, override);

  const token = await tokenFor(repo);
  const origin = appOrigin(req);
  const gate = { blocked: true, reason: "the security gate", overriddenBy: override.approvedBy };
  await upsertCheckRun({ repo, sha: body.data.sha, token, appOrigin: origin, report: null, gate });
  await upsertPrComment({ repo, prNumber: body.data.prNumber, token, appOrigin: origin, report: null, gate });

  return withSetCookie(Response.json({ ok: true, override }, { headers: NO_STORE }), a.setCookie);
}
