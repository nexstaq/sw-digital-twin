import { z } from "zod";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { alertWebhookUrl, newAlertSecret, type AlertWebhook } from "@/lib/health/alert";
import { parseRepo } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

const slugOf = (raw: string | null) => { const r = parseRepo(raw ?? ""); return `${r.owner}/${r.name}`.toLowerCase(); };
const Create = z.object({ url: alertWebhookUrl });
const strip = (w: AlertWebhook) => ({ url: w.url, createdBy: w.createdBy, createdAt: w.createdAt });

/** Configuring the alert webhook needs push access: it is told every time a node's health transitions, same rigour as every other maintainer setting. */
async function gate(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return { fail: tooMany(rl) };
  let repo: string;
  try { repo = slugOf(new URL(req.url).searchParams.get("repo")); } catch (e) { return { fail: Response.json({ error: (e as Error).message }, { status: 400 }) }; }
  const a = await authorizeRepo(req, repo, { need: "push" });
  if (!a.ok) return { fail: Response.json({ error: a.message }, { status: a.status }) };
  return { repo, a };
}

/** Never returns the signing secret: unlike a share link or an agent-webhook token, this one is read back by the app itself on every alert, so there is no "shown once" moment to protect by withholding it here - it is simply never echoed over this read path. */
export async function GET(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const w = await persist().getAlertWebhook(g.repo);
  return withSetCookie(Response.json({ webhook: w ? strip(w) : null }), g.a.setCookie);
}

/** The secret comes back once, here, because this is the only moment the maintainer needs to see it (to configure their own receiver's verification) - the app keeps using its own stored copy forever after. Replaces any existing webhook for this repo. */
export async function POST(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const parsed = Create.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Name an https webhook URL." }, { status: 400 });
  const secret = newAlertSecret();
  const webhook: AlertWebhook = { url: parsed.data.url, secret, createdBy: g.a.login ?? "unknown", createdAt: Date.now(), lastStates: {} };
  await persist().putAlertWebhook(g.repo, webhook);
  return withSetCookie(Response.json({ webhook: strip(webhook), secret }, { status: 201, headers: { "cache-control": "no-store" } }), g.a.setCookie);
}

export async function DELETE(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  await persist().putAlertWebhook(g.repo, null);
  return withSetCookie(Response.json({ ok: true }), g.a.setCookie);
}
