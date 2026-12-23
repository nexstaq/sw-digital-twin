import { z } from "zod";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { decisionFor } from "@/lib/shapes/pair";
import { MAX_DECISIONS } from "@/lib/workspace/decisions";
import { computeLinks } from "@/lib/workspace/computeLinks";
import { computeProcess } from "@/lib/workspace/computeProcess";
import { loadWorkspace } from "@/lib/workspace/load";

const payload = async (w: Extract<Awaited<ReturnType<typeof loadWorkspace>>, { ok: true }>) =>
  computeProcess(w.view, w.view.home, await computeLinks(w.view, w.declaration, w.view.home));

/**
 * The workspace's processes, and every handoff found between its repositories with what is sent against what is expected, as THIS
 * viewer may see them (see computeProcess), and whether they may confirm or reject. Behind TWIN_WORKSPACES=1.
 */
export async function GET(req: Request) {
  const w = await loadWorkspace(req, new URL(req.url).searchParams.get("home"));
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const data = await payload(w);
  const canEdit = req.headers.has("cookie") ? (await authorizeRepo(req, w.view.home, { need: "push" })).ok : false;
  const apps = w.view.apps.map((a) => ({ id: a.id, name: a.name }));
  return withSetCookie(Response.json({ ...data, apps, canEdit }), w.setCookie);
}

const Body = z.object({
  home: z.string().max(200),
  id: z.string().max(120),
  /** "clear" forgets the decision */
  status: z.enum(["confirmed", "rejected", "clear"]),
  label: z.string().trim().min(1).max(60).optional(),
});

/** Confirm or reject a handoff as it looks right now, or forget the decision. Needs push access to the home repository AND that the handoff is one this person can see. */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const raw = await req.text();
  if (raw.length > 4_000) return Response.json({ error: "Too large." }, { status: 413 });
  let body: z.infer<typeof Body> | null = null;
  try { const r = Body.safeParse(JSON.parse(raw)); body = r.success ? r.data : null; } catch { body = null; }
  if (!body || !body.id.startsWith("shape:")) return Response.json({ error: "Bad request." }, { status: 400 });

  const w = await loadWorkspace(req, body.home);
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const a = await authorizeRepo(req, w.view.home, { need: "push" });
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status });

  const h = (await payload(w)).handoffs.find((x) => x.id === body.id);
  if (!h) return Response.json({ error: "No such handoff." }, { status: 404 }); // also what someone who cannot see both ends gets

  const store = persist();
  if (body.status === "clear") await store.putLinkDecision(w.view.home, h.id, null);
  else {
    if (Object.keys(await store.getLinkDecisions(w.view.home)).length >= MAX_DECISIONS && !(h.id in (await store.getLinkDecisions(w.view.home)))) return Response.json({ error: "Too many decisions." }, { status: 409 });
    await store.putLinkDecision(w.view.home, h.id, decisionFor(h, body.status, a.login ?? "unknown", Date.now(), body.label));
  }
  const updated = (await payload(w)).handoffs.find((x) => x.id === body.id);
  return withSetCookie(Response.json({ handoff: updated }), a.setCookie ?? w.setCookie);
}
