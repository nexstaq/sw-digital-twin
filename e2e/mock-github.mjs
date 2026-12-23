// A tiny stand-in for github.com + api.github.com, so the e2e suite needs no network and no real credentials.
//   acme/shop  public;  its default branch has a FAILING "test" job.
//   acme/vault private; visible only to the signed-in test user (token tok-alice), who can push.
import { execFileSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.MOCK_PORT ?? 4010);
const here = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "tok-alice";

// one real git commit of the fixture, archived exactly like GitHub does (pax header carries the sha)
const work = mkdtempSync(path.join(tmpdir(), "mock-gh-"));
cpSync(path.join(here, "fixture"), work, { recursive: true });
// Secrets are assembled here, at run time, so no key-shaped string is ever committed to the real repo.
writeFileSync(path.join(work, "src/config.ts"), `// payments\nexport const awsKey = "${"AK" + "IA" + "IOSFODNN7" + "EXAMPLE"}";\n`);
const git = (...a) => execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: "2026-01-02T03:04:05Z", GIT_AUTHOR_DATE: "2026-01-02T03:04:05Z" } });
git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "init");
const SHA = git("rev-parse", "HEAD").trim();
const tarball = execFileSync("git", ["-C", work, "archive", "--format=tar.gz", `--prefix=acme-${SHA.slice(0, 7)}/`, "HEAD"], { maxBuffer: 1 << 26 });

// acme/flows: the same code plus a route that writes to Postgres and calls a ledger, for the flows test. A separate
// repository, so the route counts that the security and simulation tests assert on acme/shop stay as they were.
mkdirSync(path.join(work, "app/api/ledger"), { recursive: true });
writeFileSync(path.join(work, "app/api/ledger/route.ts"), `import { Pool } from "pg";

const pool = new Pool();

// records an entry locally, then mirrors it to the external ledger
export async function POST(req: Request) {
  const { id } = await req.json();
  await pool.query("INSERT INTO ledger (id) VALUES ($1)", [Number(id)]);
  await fetch("https://api.acme-ledger.io/v1/entries", { method: "POST", body: JSON.stringify({ id }) });
  return Response.json({ ok: true });
}
`);
// a typed client of that route that disagrees with it (expects `ok` as a string; the route returns a boolean), and a declared process
mkdirSync(path.join(work, "src"), { recursive: true });
writeFileSync(path.join(work, "src/ledgerClient.ts"), `type Entry = { ok: string };

export async function record(id: number) {
  const res = await fetch("/api/ledger", { method: "POST", body: JSON.stringify({ id }) });
  const out: Entry = await res.json();
  return out;
}
`);
mkdirSync(path.join(work, ".twin"), { recursive: true });
writeFileSync(path.join(work, ".twin/process.yml"), `processes:
  - id: ledger-entry
    name: Record a ledger entry
    steps:
      - { id: client, name: Checkout page, repo: acme/flows }
      - { id: api, name: Ledger route, repo: acme/flows, block: "POST /api/ledger" }
      - { id: vault, name: Vault audit, repo: acme/vault }
      - { id: ghost, name: Removed route, repo: acme/flows, block: "DELETE /api/gone" }
    handoffs:
      - { from: client, to: api, label: "records an entry" }
      - { from: api, to: vault }
      - { from: api, to: ghost }
`);
writeFileSync(path.join(work, ".twin/workspace.yml"), "name: Acme platform\napps:\n  - { id: shop, name: Shop, owner: alice, criticality: 3, repos: [acme/flows] }\n  - { id: vault, name: Vault, repos: [acme/vault], environments: [{ name: production, url: \"https://api.acme-ledger.io\" }] }\nlinks:\n  - { from: vault, to: shop, label: \"sends receipts\", kind: other }\n");
git("add", "-A"); git("commit", "-qm", "ledger route and workspace");
const FLOWS_SHA = git("rev-parse", "HEAD").trim();
const flowsTarball = execFileSync("git", ["-C", work, "archive", "--format=tar.gz", `--prefix=acme-${FLOWS_SHA.slice(0, 7)}/`, "HEAD"], { maxBuffer: 1 << 26 });

// ---- a stand-in for GitHub Actions' OIDC issuer: a real RSA key, a JWKS document, and a helper that mints signed tokens
const oidc = generateKeyPairSync("rsa", { modulusLength: 2048 });
const oidcJwk = { ...oidc.publicKey.export({ format: "jwk" }), kid: "mock-key", alg: "RS256", use: "sig" };
const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const mint = ({ repo, aud, expIn = 300, kid = "mock-key" }) => {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u({ alg: "RS256", typ: "JWT", kid });
  const body = b64u({ iss: `http://localhost:${PORT}`, aud, repository: repo, repository_owner: repo.split("/")[0], sha: SHA, ref: "refs/heads/main", workflow: "Live security test", run_id: "9001", event_name: "workflow_dispatch", actor: "alice", iat: now, nbf: now - 5, exp: now + expIn });
  return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(oidc.privateKey).toString("base64url")}`;
};

// ---- security alerts. acme/vault: Dependabot has two, code scanning needs Advanced Security, secret scanning has one (and, like the
// real API, returns the secret VALUE, which the app must never keep). acme/shop (public): the App lacks permission for all three.
const SECRET_VALUE = "AK" + "IA" + "IOSFODNN7" + "EXAMPLE";
const dependabot = [
  { number: 1, state: "open", html_url: "https://github.com/acme/vault/security/dependabot/1", dependency: { package: { ecosystem: "npm", name: "lodash" }, manifest_path: "package.json", scope: "runtime", relationship: "direct" },
    security_advisory: { ghsa_id: "GHSA-p6mc-m468-83gw", cve_id: "CVE-2020-8203", summary: "Prototype Pollution in lodash", severity: "high", cvss: { score: 7.4 }, cwes: [{ cwe_id: "CWE-1321" }] }, security_vulnerability: { package: { ecosystem: "npm", name: "lodash" }, severity: "high", first_patched_version: { identifier: "4.17.19" } } },
  { number: 2, state: "open", html_url: "https://github.com/acme/vault/security/dependabot/2", dependency: { package: { ecosystem: "npm", name: "left-pad" }, manifest_path: "package.json", scope: "runtime", relationship: "direct" },
    security_advisory: { ghsa_id: "GHSA-leftpad-0001", summary: "left-pad pads too eagerly", severity: "low" }, security_vulnerability: { package: { ecosystem: "npm", name: "left-pad" }, severity: "low", first_patched_version: { identifier: "1.3.1" } } },
];
const secretAlerts = [{ number: 3, state: "open", secret_type: "aws_access_key_id", secret_type_display_name: "AWS Access Key ID", secret: SECRET_VALUE, html_url: "https://github.com/acme/vault/security/secret-scanning/3" }];

// ---- a stand-in for the INTERNET, for the passive-check tests. The app is pointed here by PASSIVE_CHECK_FIXTURE_URL, so no real
// network is used. Three pretend sites: shop.test (badly configured), clean.test (well configured), private.test (resolves to a
// private address, which the real network guard refuses).
const FIXTURE_SECRET = "q7Zp4Lm9Xv2Kd8Tn5Rb3Wc6Yh1Jf0Ga"; // inside shop.test's exposed .env: the app must never keep it
const published = new Map(); // host -> proof token, as a person would put it in DNS / a file
const hits = new Map(); // host -> requests received (excluding the ownership-proof file)
const GOOD_H = { "strict-transport-security": "max-age=63072000; includeSubDomains", "content-security-policy": "default-src 'self'; frame-ancestors 'none'", "x-content-type-options": "nosniff", server: "cloudflare" };
function fixtureSite(host, path, scheme, method, headers) {
  if (host === "private.test") return { blocked: true, error: "private.test resolves to a non-public address, so it will not be contacted" };
  if (path === "/.well-known/mission-control-verify.txt") { const t = published.get(host); return t && scheme === "https" ? { status: 200, headers: { "content-type": "text/plain" }, body: t + "\n" } : { status: 404, headers: {}, body: "" }; }
  hits.set(host, (hits.get(host) ?? 0) + 1);
  if (host === "clean.test") {
    if (scheme === "http") return { status: 301, headers: { location: "https://clean.test/" }, body: "" };
    if (path === "/.well-known/security.txt") return { status: 200, headers: { "content-type": "text/plain" }, body: "Contact: mailto:sec@clean.test" };
    return { status: path === "/" ? 200 : 404, headers: path === "/" ? { ...GOOD_H, "content-type": "text/html" } : { "content-type": "text/html" }, body: path === "/" ? "<html>ok</html>" : "" };
  }
  if (host !== "shop.test") return { status: 404, headers: {}, body: "" };
  if (scheme === "http") return { status: 200, headers: { "content-type": "text/html" }, body: "<html>plain</html>" };
  if (method === "OPTIONS") return { status: 200, headers: { allow: "GET, HEAD, OPTIONS, TRACE" }, body: "" };
  if (path === "/") {
    const h = { "content-type": "text/html", server: "nginx/1.18.0 (Ubuntu)", "x-powered-by": "Express", "set-cookie": ["sessionid=abc123; Path=/"] };
    if (headers.origin) { h["access-control-allow-origin"] = headers.origin; h["access-control-allow-credentials"] = "true"; }
    return { status: 200, headers: h, body: "<html>shop</html>" };
  }
  if (path === "/.env") return { status: 200, headers: { "content-type": "text/plain" }, body: `NODE_ENV=production\nDB_PASSWORD=${FIXTURE_SECRET}\n` };
  if (path === "/.git/HEAD") return { status: 200, headers: { "content-type": "text/plain" }, body: "ref: refs/heads/main\n" };
  return { status: 404, headers: { "content-type": "text/html" }, body: "" };
}
const FIX_CERT = { "shop.test": { authorized: true, protocol: "TLSv1.2", daysLeft: 9, keyBits: 2048, ec: false, issuer: "Fixture CA", subject: "shop.test" }, "clean.test": { authorized: true, protocol: "TLSv1.3", daysLeft: 80, keyBits: 256, ec: true } };

// acme/fresh is public and exists for specs that need a repo nothing else has touched (no scan, no events). It is not in the
// installation's repository list, so it does not change what any other spec sees in the picker or the org board.
const REPOS = { "acme/shop": { private: false }, "acme/vault": { private: true }, "acme/fresh": { private: false, unlisted: true }, "acme/flows": { private: false, unlisted: true } };
const authed = (req) => req.headers.authorization === `Bearer ${TOKEN}`;
const visible = (name, req) => REPOS[name] && (!REPOS[name].private || authed(req));
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const ago = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

// 10 runs on main: the newest failed, so the pipeline must read as failing
const runs = Array.from({ length: 10 }, (_, i) => ({
  id: 1000 - i, path: ".github/workflows/ci.yml", name: "CI", head_branch: "main", head_sha: SHA, event: "push", status: "completed",
  conclusion: i === 0 ? "failure" : "success", run_attempt: 1, created_at: ago(1 + i * 3), updated_at: ago(1 + i * 3), html_url: `https://github.com/acme/shop/actions/runs/${1000 - i}`,
}));
const jobsFor = (id) => ({ jobs: [
  { name: "lint", status: "completed", conclusion: "success", html_url: `https://github.com/acme/shop/actions/runs/${id}/job/1`, steps: [{ name: "Run lint", conclusion: "success" }] },
  { name: "test", status: "completed", conclusion: id === 1000 ? "failure" : "success", html_url: `https://github.com/acme/shop/actions/runs/${id}/job/2`, steps: [{ name: "Run unit tests", conclusion: id === 1000 ? "failure" : "success" }] },
  { name: "deploy", status: "completed", conclusion: id === 1000 ? "skipped" : "success", html_url: `https://github.com/acme/shop/actions/runs/${id}/job/3`, steps: [] },
] });

// ---- OSV.dev stand-in: lodash 4.17.15 has two advisories, nothing else does
const ADVISORIES = {
  "GHSA-p6mc-m468-83gw": { id: "GHSA-p6mc-m468-83gw", aliases: ["CVE-2020-8203"], summary: "Prototype Pollution in lodash", severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:H/A:H" }], database_specific: { cwe_ids: ["CWE-1321"], severity: "HIGH" }, affected: [{ package: { name: "lodash", ecosystem: "npm" }, ranges: [{ events: [{ introduced: "0" }, { fixed: "4.17.19" }] }] }], references: [{ type: "ADVISORY", url: "https://github.com/advisories/GHSA-p6mc-m468-83gw" }] },
  "GHSA-35jh-r3h4-6jhm": { id: "GHSA-35jh-r3h4-6jhm", aliases: ["CVE-2021-23337"], summary: "Command Injection in lodash", severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H" }], database_specific: { cwe_ids: ["CWE-77"], severity: "HIGH" }, affected: [{ package: { name: "lodash", ecosystem: "npm" }, ranges: [{ events: [{ fixed: "4.17.21" }] }] }], references: [] },
};

createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  let m;
  // ---- github.com (OAuth)
  if (p === "/login/oauth/authorize") {
    const to = new URL(url.searchParams.get("redirect_uri"));
    to.searchParams.set("code", "code-1"); to.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(302, { location: to.toString() }); return res.end();
  }
  if (p === "/login/oauth/access_token") return json(res, 200, { access_token: TOKEN, refresh_token: "r-1", expires_in: 28800 });
  // ---- api.github.com
  if (p === "/user") return authed(req) ? json(res, 200, { id: 1, login: "alice", avatar_url: null }) : json(res, 401, {});
  if (p === "/user/installations") return authed(req) ? json(res, 200, { installations: [{ id: 1, account: { login: "acme", avatar_url: null } }] }) : json(res, 401, {});
  if ((m = /^\/user\/memberships\/orgs\/([\w-]+)$/.exec(p))) {
    if (!authed(req)) return json(res, 401, {});
    return m[1] === "acme" ? json(res, 200, { role: "admin", state: "active" }) : json(res, 404, { message: "Not Found" });
  }
  if (p === "/user/installations/1/repositories") {
    return json(res, 200, { repositories: Object.entries(REPOS).filter(([, r]) => !r.unlisted).map(([full_name, r]) => ({ full_name, private: r.private, description: "Fixture repo", language: "TypeScript", pushed_at: ago(2), permissions: { push: true } })) });
  }
  if ((m = /^\/repos\/(acme\/[\w-]+)$/.exec(p))) {
    if (!visible(m[1], req)) return json(res, 404, { message: "Not Found" });
    return json(res, 200, { default_branch: "main", private: REPOS[m[1]].private, permissions: authed(req) ? { pull: true, push: true } : undefined });
  }
  if ((m = /^\/repos\/(acme\/[\w-]+)\/tarball(\/.*)?$/.exec(p))) {
    if (!visible(m[1], req)) return json(res, 404, { message: "Not Found" });
    res.writeHead(200, { "content-type": "application/x-gzip" }); return res.end(m[1] === "acme/flows" ? flowsTarball : tarball);
  }
  if ((m = /^\/repos\/(acme\/[\w-]+)\/actions\/runs$/.exec(p))) return visible(m[1], req) ? json(res, 200, { workflow_runs: m[1] === "acme/shop" ? runs : [] }) : json(res, 404, {});
  if ((m = /^\/repos\/acme\/[\w-]+\/actions\/runs\/(\d+)\/jobs$/.exec(p))) return json(res, 200, jobsFor(Number(m[1])));
  if (/^\/repos\/acme\/[\w-]+\/deployments$/.test(p)) return json(res, 200, []);
  if (/^\/repos\/acme\/[\w-]+\/commits\/[0-9a-f]+$/.test(p)) return json(res, 200, { commit: { committer: { date: "2026-01-02T03:04:05Z" } } });
  if (p === "/v1/querybatch" && req.method === "POST") {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => json(res, 200, { results: JSON.parse(body).queries.map((q) => ({ vulns: q.package.name === "lodash" && q.version === "4.17.15" ? Object.keys(ADVISORIES).map((id) => ({ id })) : [] })) }));
    return;
  }
  if ((m = /^\/v1\/vulns\/([\w-]+)$/.exec(p))) return ADVISORIES[m[1]] ? json(res, 200, ADVISORIES[m[1]]) : json(res, 404, {});
  // file contents at the scanned commit (private repos only for the signed-in user), raw like GitHub's raw media type
  if ((m = /^\/repos\/(acme\/[\w-]+)\/contents\/(.+)$/.exec(p))) {
    if (!visible(m[1], req)) return json(res, 404, { message: "Not Found" });
    const file = path.join(work, decodeURIComponent(m[2]));
    if (!file.startsWith(work + path.sep) || !existsSync(file)) return json(res, 404, { message: "Not Found" });
    res.writeHead(200, { "content-type": "text/plain" }); return res.end(readFileSync(file));
  }
  if (p === "/.well-known/jwks") return json(res, 200, { keys: [oidcJwk] });
  if (p === "/__oidc/token") { // test helper: mints a token the way GitHub Actions would
    const q = url.searchParams;
    return json(res, 200, { value: mint({ repo: q.get("repo"), aud: q.get("aud"), expIn: Number(q.get("expIn") ?? 300), kid: q.get("kid") ?? "mock-key" }) });
  }
  if ((m = /^\/repos\/(acme\/[\w-]+)\/(dependabot|code-scanning|secret-scanning)\/alerts(?:\/(\d+)\/locations)?$/.exec(p))) {
    const [, name, kind, n] = m;
    if (!visible(name, req)) return json(res, 404, { message: "Not Found" });
    if (name !== "acme/vault") return json(res, 403, { message: "Resource not accessible by integration" });
    if (kind === "dependabot") return json(res, 200, dependabot);
    if (kind === "code-scanning") return json(res, 403, { message: "Advanced Security must be enabled for this repository to use code scanning." });
    return n ? json(res, 200, [{ type: "commit", details: { path: "src/config.ts", start_line: 2, blob_sha: "x" } }]) : json(res, 200, secretAlerts);
  }
  if (p === "/__passive/request") {
    const q = url.searchParams; const host = q.get("host");
    const r = fixtureSite(host, q.get("path"), q.get("scheme"), q.get("method"), JSON.parse(q.get("headers") || "{}"));
    if (r.blocked) return json(res, 400, { error: r.error, blocked: true });
    return json(res, 200, { ...r, bytes: r.body.length, truncated: false });
  }
  if (p === "/__passive/cert") { const c = FIX_CERT[url.searchParams.get("host")]; return c ? json(res, 200, c) : json(res, 502, { error: "no certificate" }); }
  if (p === "/__passive/dns") {
    const name = url.searchParams.get("name"), type = url.searchParams.get("type");
    const m = /^_mission-control-verify\.(.+)$/.exec(name);
    if (type === "TXT" && m) return published.has(m[1]) ? json(res, 200, [published.get(m[1])]) : json(res, 404, { error: "ENODATA" });
    if (type === "MX" && name === "shop.test") return json(res, 200, ["mail.shop.test"]);
    if (type === "TXT" && (name === "shop.test" || name === "_dmarc.shop.test")) return json(res, 200, []);
    return json(res, 404, { error: "ENODATA" });
  }
  if (p === "/__passive/publish") { published.set(url.searchParams.get("host"), url.searchParams.get("token")); return json(res, 200, { ok: true }); }
  if (p === "/__passive/unpublish") { published.delete(url.searchParams.get("host")); return json(res, 200, { ok: true }); }
  if (p === "/__passive/stats") return json(res, 200, { hits: Object.fromEntries(hits) });
  if (p === "/__passive/reset") { hits.clear(); published.clear(); return json(res, 200, { ok: true }); }
  if (p === "/__health") return json(res, 200, { ok: true, sha: SHA });
  json(res, 404, { message: `mock has no ${p}` });
}).listen(PORT, () => console.log(`mock github on ${PORT}, fixture commit ${SHA.slice(0, 7)}`));
