import { z } from "zod";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { DEFAULT_GATE_POLICY } from "@/lib/security/gate";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { SEVERITIES } from "@/lib/security/types";

const NO_STORE = { "cache-control": "private, no-store" };
const err = (error: string, status: number) => Response.json({ error }, { status, headers: NO_STORE });
const Body = z.object({ repo: z.string().max(200), enabled: z.boolean(), minSeverity: z.enum(SEVERITIES), crownPath: z.boolean(), undetectedPrivileged: z.boolean() });

/** Who may turn the security gate (Z1) on for a repo's agent-authored PRs: maintainers, same as every other setting. */
async function authGate(req: Request, raw: string | null) {
  let repo: string;
  try { const r = parseRepo(raw ?? ""); repo = `${r.owner}/${r.name}`.toLowerCase(); } catch (e) { return { fail: err((e as Error).message, 400) }; }
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return { fail: err(a.message, a.status) };
  return { repo, a };
}

export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.domains);
  if (!rl.ok) return tooMany(rl);
  const g = await authGate(req, new URL(req.url).searchParams.get("repo"));
  if (g.fail) return g.fail;
  const policy = (await persist().getGatePolicy(g.repo)) ?? DEFAULT_GATE_POLICY;
  return withSetCookie(Response.json(policy, { headers: NO_STORE }), g.a.setCookie);
}

/** Replaces the whole policy. Never itself blocks anything: the webhook only ever reads this to decide what the next check says. */
export async function PUT(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return err("Bad request.", 400);
  const g = await authGate(req, body.data.repo);
  if (g.fail) return g.fail;
  const policy = { enabled: body.data.enabled, minSeverity: body.data.minSeverity, crownPath: body.data.crownPath, undetectedPrivileged: body.data.undetectedPrivileged };
  await persist().putGatePolicy(g.repo, policy);
  return withSetCookie(Response.json(policy, { headers: NO_STORE }), g.a.setCookie);
}
