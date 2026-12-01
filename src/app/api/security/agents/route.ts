import { z } from "zod";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

const NO_STORE = { "cache-control": "private, no-store" };
const err = (error: string, status: number) => Response.json({ error }, { status, headers: NO_STORE });
const MAX_NAMES = 50;
const Body = z.object({ repo: z.string().max(200), names: z.array(z.string().min(1).max(80)).max(MAX_NAMES) });

/** Who may recognise their own bot/agent accounts for a repo's Triage dashboard (Z0): maintainers, same as every other setting. */
async function gate(req: Request, raw: string | null) {
  let repo: string;
  try { const r = parseRepo(raw ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return { fail: err((e as Error).message, 400) }; }
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return { fail: err(a.message, a.status) };
  return { repo, a };
}

export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.domains);
  if (!rl.ok) return tooMany(rl);
  const g = await gate(req, new URL(req.url).searchParams.get("repo"));
  if (g.fail) return g.fail;
  return withSetCookie(Response.json({ names: await persist().getAgentAllowlist(g.repo) }, { headers: NO_STORE }), g.a.setCookie);
}

/** Replaces the whole list: a maintainer's own, explicit say on which accounts to recognise, on top of the built-in known agents. */
export async function PUT(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return err("Bad request.", 400);
  const g = await gate(req, body.data.repo);
  if (g.fail) return g.fail;
  const names = [...new Set(body.data.names.map((n) => n.trim()).filter(Boolean))];
  await persist().putAgentAllowlist(g.repo, names);
  return withSetCookie(Response.json({ names }, { headers: NO_STORE }), g.a.setCookie);
}
