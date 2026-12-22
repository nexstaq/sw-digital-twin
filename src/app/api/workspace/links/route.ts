import { z } from "zod";
import { authorizeRepo, withSetCookie } from "@/lib/auth/viewer";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";
import { MAX_DECISIONS } from "@/lib/workspace/decisions";
import { computeLinks } from "@/lib/workspace/computeLinks";
import { loadWorkspace } from "@/lib/workspace/load";

/**
 * Links between the applications of a workspace, with their evidence, as THIS viewer may see them (see computeLinks), and whether they
 * may confirm or reject them. Behind TWIN_WORKSPACES=1.
 */
export async function GET(req: Request) {
  const home = new URL(req.url).searchParams.get("home");
  const w = await loadWorkspace(req, home);
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const links = await computeLinks(w.view, w.declaration, w.view.home);
  // deciding needs push access to the HOME repository, where the decisions are kept and the file that declares the workspace lives
  const canEdit = req.headers.has("cookie") ? (await authorizeRepo(req, w.view.home, { need: "push" })).ok : false;
  const apps = w.view.apps.map((a) => ({ id: a.id, name: a.name, owner: a.owner, criticality: a.criticality, environments: a.environments, repos: a.repos.map((r) => ({ repo: r.repo, status: r.status })) }));
  return withSetCookie(Response.json({ name: w.view.name, home: w.view.home, apps, links, canEdit, hidden: w.view.hidden, partial: w.view.partial }), w.setCookie);
}

const Body = z.object({
  home: z.string().max(200),
  id: z.string().max(120),
  /** "clear" forgets the decision and puts the link back in the queue */
  status: z.enum(["confirmed", "rejected", "clear"]),
  label: z.string().trim().min(1).max(60).optional(),
});

/** Confirm, reject, edit the label of, or reset a detected link. Needs push access to the home repository AND that the link is one this person can see. */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const raw = await req.text();
  if (raw.length > 4_000) return Response.json({ error: "Too large." }, { status: 413 });
  let body: z.infer<typeof Body> | null = null;
  try { const r = Body.safeParse(JSON.parse(raw)); body = r.success ? r.data : null; } catch { body = null; }
  if (!body) return Response.json({ error: "Bad request." }, { status: 400 });

  const w = await loadWorkspace(req, body.home);
  if (!w.ok) return Response.json({ error: w.message }, { status: w.status });
  const a = await authorizeRepo(req, w.view.home, { need: "push" });
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status });

  const link = (await computeLinks(w.view, w.declaration, w.view.home)).find((l) => l.id === body.id);
  if (!link) return Response.json({ error: "No such link." }, { status: 404 }); // also what a person who cannot see its evidence gets
  if (link.status === "declared") return Response.json({ error: "This link is declared in .twin/workspace.yml. Change it there." }, { status: 409 });

  const store = persist();
  if (body.status === "clear") await store.putLinkDecision(w.view.home, link.id, null);
  else {
    if (Object.keys(await store.getLinkDecisions(w.view.home)).length >= MAX_DECISIONS) return Response.json({ error: "Too many decisions." }, { status: 409 });
    await store.putLinkDecision(w.view.home, link.id, { status: body.status, label: body.label, by: a.login ?? "unknown", at: Date.now() });
  }
  const updated = (await computeLinks(w.view, w.declaration, w.view.home)).find((l) => l.id === body.id);
  return withSetCookie(Response.json({ link: updated }), a.setCookie ?? w.setCookie);
}
