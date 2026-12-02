import { authorizeOrg, withSetCookie } from "@/lib/auth/viewer";
import { listRepos } from "@/lib/auth/github";
import { buildOrgDashboard, summarizeRepo } from "@/lib/org/dashboard";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

const NO_STORE = { "cache-control": "private, no-store" };
const AGENT_ACTIVITY_WINDOW_MS = 24 * 3_600_000;

/**
 * Z2: one dashboard aggregating every repository this GitHub organisation has connected to the App - which repos
 * have agents actively committing right now, which commits are pending the security gate (Z1), and the existing
 * safety-score trend per repo. Limited to this org's own owners/admins (`authorizeOrg`): a maintainer who can push
 * to one connected repo does not thereby get to see every other repo's aggregate state.
 */
export async function GET(req: Request) {
  const rl = rateLimit(req, LIMITS.write);
  if (!rl.ok) return tooMany(rl);
  const org = new URL(req.url).searchParams.get("org")?.trim().toLowerCase();
  if (!org) return Response.json({ error: "Name an organisation." }, { status: 400 });

  const a = await authorizeOrg(req, org);
  if (!a.ok) return Response.json({ error: a.message }, { status: a.status, headers: NO_STORE });

  let all: Awaited<ReturnType<typeof listRepos>>;
  try { all = await listRepos(a.token); } catch { return Response.json({ error: "Could not list this organisation's repositories from GitHub." }, { status: 502, headers: NO_STORE }); }
  const repos = all.filter((r) => r.owner.toLowerCase() === org);

  const store = persist();
  const now = Date.now();
  const summaries = await Promise.all(repos.map(async (repo) => {
    const [set, events, overrides] = await Promise.all([
      store.getFindings(repo.fullName), store.getTriageEvents(repo.fullName), store.getGateOverrides(repo.fullName),
    ]);
    return summarizeRepo({ repo, set, events, overrides, now, windowMs: AGENT_ACTIVITY_WINDOW_MS });
  }));

  const res = Response.json(buildOrgDashboard(org, summaries, now), { headers: NO_STORE });
  return withSetCookie(res, a.setCookie);
}
