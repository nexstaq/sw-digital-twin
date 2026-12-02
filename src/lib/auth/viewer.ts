import { needsMaintainer, type AccessSettings, type ViewId } from "@/lib/access/views";
import { isPublicRepo } from "@/lib/github/signals";
import { persist } from "@/lib/persist";
import { tokenFor } from "@/lib/github/app";
import { oauthConfig, orgRole, refreshTokens, repoAccess, type RepoAccess } from "./github";
import { parseCookies, readSession, SESSION_COOKIE, SESSION_TTL_MS, seal, secretOk, setCookie, type Session } from "./session";

const REFRESH_WINDOW = 5 * 60_000;
const secureCookies = () => process.env.NODE_ENV === "production" || (process.env.APP_URL ?? "").startsWith("https:");

export interface Viewer { session: Session; /** Set-Cookie value to attach to the response, when the token was refreshed */ setCookie?: string }

/** The signed-in user for a request, refreshing their GitHub token when it is about to expire. Null when signed out. */
export async function viewerOf(req: Request, o: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: number } = {}): Promise<Viewer | null> {
  const env = o.env ?? process.env;
  const secret = env.SESSION_SECRET;
  if (!secretOk(secret)) return null;
  const now = o.now ?? Date.now();
  let session = readSession(parseCookies(req.headers.get("cookie"))[SESSION_COOKIE], secret, now);
  if (!session) return null;
  if (session.tokenExp - now > REFRESH_WINDOW) return { session };

  const cfg = oauthConfig(env);
  if (!session.refresh || !cfg) return session.tokenExp > now ? { session } : null;
  try {
    const t = await refreshTokens(cfg, session.refresh, o.fetch ?? fetch, now);
    session = { ...session, token: t.token, refresh: t.refresh ?? session.refresh, tokenExp: t.tokenExp, exp: now + SESSION_TTL_MS };
    return { session, setCookie: setCookie(SESSION_COOKIE, seal(session, secret), { maxAgeSec: SESSION_TTL_MS / 1000, secure: secureCookies() }) };
  } catch { return null; } // refresh token revoked or expired: signed out
}

export type Authz =
  | { ok: true; /** token to read the repo with (installation token if the App is installed, else the user's) */ token?: string; private: boolean; access?: RepoAccess; /** the signed-in user, if any */ login?: string; setCookie?: string }
  | { ok: false; status: 401 | 403 | 429 | 502; message: string };

/**
 * The single rule for who may see a repo:
 *  - a public repo: anyone (read with the shared token for rate limit, if any);
 *  - anything else: only a signed-in user whom GitHub (asked with THEIR token) says can read it.
 * The App's token is used for reading only AFTER that check passes, so it can never reveal a repo to someone GitHub would refuse.
 */
export async function authorizeRepo(req: Request, repo: string, o: { need?: "read" | "push"; /** the view being opened: the repo's access setting for it may raise `need` to push */ view?: ViewId; deps?: { settings?: (repo: string) => Promise<AccessSettings>; isPublic?: typeof isPublicRepo; access?: typeof repoAccess; appToken?: typeof tokenFor; viewer?: typeof viewerOf } } = {}): Promise<Authz> {
  const d = { settings: (r: string) => persist().getAccess(r), isPublic: isPublicRepo, access: repoAccess, appToken: tokenFor, viewer: viewerOf, ...o.deps };
  let need = o.need ?? "read";
  // a maintainer may have limited this view to maintainers. Fail closed: if we cannot read the setting we do not guess.
  let limited = false;
  if (o.view && need === "read") {
    try { limited = needsMaintainer(await d.settings(repo), o.view); } catch { return { ok: false, status: 502, message: "Could not check this repository's access settings." }; }
    if (limited) need = "push";
  }
  let pub: boolean;
  try { pub = await d.isPublic(repo); } catch (e) { return { ok: false, status: 429, message: e instanceof Error ? e.message : "Could not reach GitHub." }; }

  const v = await d.viewer(req);
  if (pub && need === "read") return { ok: true, private: false, token: await d.appToken(repo), login: v?.session.login, setCookie: v?.setCookie };
  if (!v) return { ok: false, status: 401, message: limited ? "This view is limited to the repository's maintainers. Sign in with GitHub." : pub ? "Sign in with GitHub to do that." : "This repository is private or doesn't exist. Sign in with GitHub and install the app to see private repositories." };

  let access: RepoAccess;
  try { access = await d.access(v.session.token, repo); } catch { return { ok: false, status: 502, message: "Could not check your access with GitHub." }; }
  if (!access.read) return { ok: false, status: 403, message: "GitHub says your account can't see this repository." };
  if (need === "push" && !access.push) return { ok: false, status: 403, message: limited ? "This view is limited to the repository's maintainers." : "You need write access to this repository to change it." };
  return { ok: true, private: access.private, access, login: v.session.login, token: (await d.appToken(repo, { installationOnly: true })) ?? v.session.token, setCookie: v.setCookie };
}

export type OrgAuthz =
  | { ok: true; login: string; token: string; setCookie?: string }
  | { ok: false; status: 401 | 403 | 502; message: string };

/**
 * Who may see the organisation-level dashboard (Z2): a GitHub organisation **owner or admin**, checked with their
 * own token, never our app's. Deliberately narrower than per-repo push access — a repo maintainer who is not an org
 * admin does not get to see every other repo's aggregate state just because they can push to one of them. This is
 * an existing GitHub role, not a new one invented by this app, so there is nothing extra to configure or forget.
 */
export async function authorizeOrg(req: Request, org: string, o: { deps?: { orgRole?: typeof orgRole; viewer?: typeof viewerOf } } = {}): Promise<OrgAuthz> {
  const d = { orgRole, viewer: viewerOf, ...o.deps };
  const v = await d.viewer(req);
  if (!v) return { ok: false, status: 401, message: "Sign in with GitHub to see the organisation dashboard." };
  let role: Awaited<ReturnType<typeof orgRole>>;
  try { role = await d.orgRole(v.session.token, org); } catch { return { ok: false, status: 502, message: "Could not check your role with GitHub." }; }
  if (!role || !role.active || role.role !== "admin") return { ok: false, status: 403, message: "The organisation dashboard is limited to this organisation's owners and admins." };
  return { ok: true, login: v.session.login, token: v.session.token, setCookie: v.setCookie };
}

/** Attach a refreshed-session cookie to a response. */
export function withSetCookie(res: Response, cookie?: string): Response {
  if (cookie) res.headers.append("set-cookie", cookie);
  return res;
}
