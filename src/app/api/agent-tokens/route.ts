import { z } from "zod";
import { appOrigin } from "@/lib/auth/origin";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { newAgentTokenId } from "@/lib/security/agentToken";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { hashSecret, newSecret } from "@/lib/share/token";

const MAX_LIVE = 20;
const slugOf = (raw: string | null) => { const r = parseRepo(raw ?? ""); return `${r.owner}/${r.name}`.toLowerCase(); };
const Create = z.object({ label: z.string().trim().max(60).optional() });
const strip = (t: { id: string; label?: string; createdBy: string; createdAt: number; revokedAt?: number }) => ({ id: t.id, label: t.label, createdBy: t.createdBy, createdAt: t.createdAt, revokedAt: t.revokedAt });

/** Issuing and revoking Z5 tokens needs push access: a live token can trigger a scan directly, so only maintainers hand them out. */
async function gate(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return { fail: tooMany(rl) };
  let repo: string;
  try { repo = slugOf(new URL(req.url).searchParams.get("repo")); } catch (e) { return { fail: Response.json({ error: (e as Error).message }, { status: 400 }) }; }
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return { fail: Response.json({ error: a.message }, { status: a.status }) };
  return { repo, a };
}

export async function GET(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  return withSetCookie(Response.json({ tokens: (await persist().listAgentTokens(g.repo)).map(strip) }), g.a.setCookie);
}

/** The secret comes back once. Only its hash is stored, so a lost token cannot be recovered, only replaced. */
export async function POST(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const parsed = Create.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  const store = persist();
  if ((await store.listAgentTokens(g.repo)).filter((t) => !t.revokedAt).length >= MAX_LIVE) return Response.json({ error: `At most ${MAX_LIVE} active tokens. Revoke one first.` }, { status: 409 });
  const secret = newSecret();
  const token = { id: newAgentTokenId(), hash: hashSecret(secret), label: parsed.data.label || undefined, createdBy: g.a.login ?? "unknown", createdAt: Date.now() };
  await store.addAgentToken(g.repo, token);
  return withSetCookie(Response.json({
    token: strip(token), secret,
    endpoint: `${appOrigin(req)}/api/webhooks/agent?repo=${encodeURIComponent(g.repo)}`,
  }, { status: 201, headers: { "cache-control": "no-store" } }), g.a.setCookie);
}

export async function DELETE(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f]{12}$/.test(id)) return Response.json({ error: "Bad request." }, { status: 400 });
  const ok = await persist().revokeAgentToken(g.repo, id, Date.now());
  return withSetCookie(ok ? Response.json({ ok: true }) : Response.json({ error: "No such active token." }, { status: 404 }), g.a.setCookie);
}
