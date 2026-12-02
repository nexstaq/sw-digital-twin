# Security analysis (S1 to S4)

A security view of the same map. Open **Security** from the health map (maintainers only), run a scan, and see which parts of the
system carry which risks, down to the file and line.

## What S1 checks
| Analyzer | Finds | Pinned to |
|---|---|---|
| Dependencies (`analyzers/dependencies.ts`) | Known CVEs in npm (package-lock, pnpm, yarn), PyPI (requirements.txt, poetry.lock), Go (go.mod), crates (Cargo.lock) via **OSV.dev** (free, no key) | where the dependency is declared (manifest line), else the lockfile |
| Secrets (`secrets.ts`) | Private keys, AWS/GitHub/Stripe/Slack/npm/Google keys, DB URLs with passwords, entropy-checked hard-coded credentials | file:line. Value is never stored |
| Pipelines (`pipeline.ts`) | `pull_request_target` + PR checkout (pwn request), script injection, unpinned actions, broad token permissions, `curl \| sh` | workflow line |
| Containers (`container.ts`) | Root user, unpinned base image, secrets in `ENV`/`ARG`, `curl \| sh`, `ADD url`, `chmod 777`, SSH; compose `privileged`, host network/pid, docker socket | Dockerfile / compose line |

**Reachability.** A vulnerable package is marked *direct / transitive / dev-only*, and for npm, PyPI and Go we look for real imports
in your source ("imported by src/a.ts"). That feeds the ranking (`priority()` in `map.ts`): a high CVE in a library your code
imports outranks the same CVE in a dev tool nothing imports.

**Honesty rules.** An analyzer that fails, or an OSV outage, becomes a visible warning, never a silent all-clear. A clean result
reads "these checks passed, not that the software is proven secure". Test fixtures and templates are demoted, not ignored.

## How it shows up
- `securityGraph()` recolours the existing map by worst finding (critical/high = high risk, medium = medium, none = low). The canvas
  is unchanged; it gets a "security" vocabulary (High risk / Low risk) and drops health-only chrome (lenses, deploy timeline).
- Findings attach to the **package or service that owns the file** (a datastore that merely cites `package.json` does not own it).
  Counts roll up to every ancestor, so a block glows for what is inside it and leads with its worst finding.
- Posture card: grade (a critical caps it at D), severity bar, a category filter that recolours the map, "fix first" list.
- Deep dive: block → part → finding → the exact lines (highlighted), why it matters, how to fix, CVEs with fixed versions, CWE/OWASP.

## Privacy and access
- **Findings store path, line, rule, reason. Never source code or a secret's value** (`Finding` in `types.ts`). The code excerpt is
  fetched from GitHub when a finding is opened, with the caller's own access, secrets redacted, a private key shown as its header
  line only. `/api/security/snippet` serves only files a stored finding points at.
- **Push access required** for scan, findings and snippet. Vulnerability lists are more sensitive than architecture. Share links and
  the badge never include findings (tested).
- Scan is rate-limited (3/min per client), BotID-protected on Vercel, and capped to 2 concurrent per instance.

## Pen testing: the boundary
We do **not** run attack traffic from our servers: that would let anyone aim our infrastructure at third parties. Planned instead
(S3/S4): active tests run in the customer's own CI (a GitHub Action running ZAP/Nuclei against their staging, uploading SARIF to us);
passive checks (TLS, headers, cookie flags, exposed files) only against a domain whose ownership has been proven; a generated test
plan from the graph for a human tester.

## S2: code analysis, attack paths, reports, trend

### Code analysis (`analyzers/code.ts`)
JavaScript, TypeScript, TSX and Python are parsed with tree-sitter (the same grammars the map uses), so rules match code structure, not text.
| Rule | Flags | Does NOT flag |
|---|---|---|
| `CODE/sql-injection` | SQL built with a template string, `+`, f-string, `%` or `.format`, worst when request data reaches it | parameterised queries; tagged templates (`sql\`...\``, Prisma `$queryRaw\`\``), which bind values |
| `CODE/command-injection` | `exec`/`execSync` with built text, `spawn` with `shell: true`, `os.system`, `subprocess(shell=True)` | `execFile` with an argument array; fixed strings; files that never import `child_process` |
| `CODE/eval` | `eval`, `new Function`, Python `eval`/`exec` on non-literal text | literals and module-level constant strings |
| `CODE/xss-react`, `CODE/xss-dom` | `dangerouslySetInnerHTML`, `innerHTML =`, `document.write` with variables; JSON in a `<script>` without escaping `<` | sanitised values; constants; JSON-LD with `<` escaped |
| `CODE/ssrf` | server-side fetch of a URL taken from the request | client components (`"use client"`); relative or fixed-origin URLs |
| `CODE/path-traversal`, `CODE/open-redirect` | request data reaching a file path or a redirect | normalised/`basename`d paths; fixed targets |
| crypto and config | MD5/SHA-1, `Math.random` for tokens, disabled TLS verification, insecure cookies, JWT `none` algorithm or a literal secret, CORS `*` with credentials, `pickle`/unsafe `yaml.load`, Flask debug mode | |
| `CODE/no-auth-seen` | a request handler that accepts writes with no authentication check and no project-wide auth middleware | read-only routes; anything covered by auth middleware. LOW and low-confidence, and says it can be a false alarm |

Severity is decided by whether request data reaches the sink (high) or only "some variable" does (medium, low confidence). It is a
heuristic that ranks, not proof. Tests, generated, minified and declaration files are skipped. Found by running it on a real Next.js
app: three false positives (a client-side relative fetch, JSON-LD with `<` escaped, a constant passed to a sink), now covered by tests.

### Attack paths (`paths.ts`)
From each **foothold** (the nearest service above a group of public endpoints, or a pipeline an outsider can trigger via
`pull_request_target`/script injection) the map's real edges are walked, depth-limited, to the **assets** (datastores, external
services, queues, environments). Web paths walk `calls`/`reads`/`publishes`; pipeline paths walk `triggers`/`deploys_to`. `deploys_to`
is deliberately NOT a route from an endpoint (it says where something is hosted), and `depends_on` adds exposure (a vulnerable shared
package) but is never walked. A path is reported only if something risky is on it, or endpoints accept unauthenticated writes. A
missing edge in the map means a missing path, not a safe one. The canvas shows a path with its "impact" highlight.

### Triage (`src/lib/triage/engine.ts`, `src/lib/security/triage.ts`, the `/triage` page)
One ranked list, findings on the same attack path grouped into a chain. `triage/engine.ts` is deliberately domain-agnostic
(rank by a caller-supplied score, group by a caller-supplied key) so a later triage of something unrelated to security findings
can reuse it untouched. `security/triage.ts` is the only caller so far: it scores on top of `rank()` (X4-X7's existing
severity + verdict combinator, never changed) adding two things `rank()` doesn't look at — sitting on a real chain to a
crown jewel, and being a detection gap — each reason grounded in a real field already on the finding (its own `reason`, or
the simulation's `summary`), never an invented claim. A finding on more than one path groups under the highest-risk one.
`priority()`/`rank()`/the safety score are asserted unchanged by a test. No new API route for the ranked list itself: the page
reuses `useSecurity()`'s already-loaded graph and finding set client-side, the same way the Security page's own attack-path
card does.

#### Live feed (`src/lib/security/activity.ts`, `/api/security/triage/stream`, Y3)
The SAME `/triage` page, not a second one: a chronological feed of every incremental scan (push or pull request, Y1/Y2),
above the ranked list. `activity.ts` builds one `TriageEvent` per scan — only ids and a plain-language headline, never a
finding's own text — and `Persist.putTriageEvent`/`getTriageEvents` store the last `MAX_EVENTS` (200) per repo, the same
append-and-cap shape `mergeBuckets` already uses for runtime telemetry. The webhook route (`Y1`/`Y2`) appends one after each
scan and `poke()`s the repo (the same in-process bus `src/lib/github/bus.ts` already used for live health); the stream
route wakes on that poke, sends the stored history first (so a reload shows it without re-running anything), then every new
event as it lands, or a `tick` so the client knows the connection is alive. A feed entry deep-links into the SAME
`FindingPanel`/map-highlight the ranked list already uses, and only when the finding is still in the loaded set (a PR's
scan is never persisted, so its findings are not there to open); a push event IS persisted, so reloading the Security
page's own finding set — which `reload()` does on every new event — re-sorts the ranked list in place, no second data
model. Needs push access, same as the rest of the page; never reachable through a share link.

#### Agent tagging (`src/lib/github/agent.ts`, `/api/security/agents`, Z0)
Which AI coding agent (if any) authored a commit or PR, shown on both the ranked list and the live feed, from signals
already on the ONE webhook delivery Y1/Y2 already read — never a second, per-tool integration. `detectAgent()` checks,
in order: a maintainer's own allow-list entry (`Persist.getAgentAllowlist`/`putAgentAllowlist`, edited from the Triage
page itself, no deploy needed); a built-in pattern (Claude Code, GitHub Copilot, Cursor, Devin) matched against a
commit's `Co-authored-by:` trailer, an author/sender login, or a PR label; otherwise, if the account is flagged as a
bot/App (GitHub's own `sender.type`/`user.type`, or a login ending `[bot]`) but matches nothing known, a generic
"an automated commit" at low confidence — never a guess at which tool, never silently dropped. An ordinary human
commit gets no tag at all. The tag travels on the `TriageEvent` itself (`agent?: AgentMatch`); the ranked list looks
up a finding's tag from whichever event's `newIds` named it, so adding this needed no change to `Finding` itself.

#### Security gate (`src/lib/security/gate.ts`, `/api/security/gate-policy`, `/api/security/gate-override`, Z1)
A maintainer-configurable policy, per repo, off by default (`DEFAULT_GATE_POLICY`): for an agent-authored PR only
(Z0), `evaluateGate()` checks whether any of Y1's `newOrChanged` findings, at or above a configured severity, either
sits on an attack chain to a crown jewel (Y0's own chain membership) or is a new detection gap (X7) — each trigger
switchable on its own. When it fires, the webhook route (Y1/Y2) posts a **failing** check and a PR comment instead
of the usual neutral/success one; this never blocks a merge by itself — GitHub only blocks on a check a maintainer
has separately marked "required" in their own branch protection settings, which this app cannot set from a webhook.
A human overrides it by recording `{sha, approvedBy, approvedAt, reason?}` for that PR's *exact* head sha
(`Persist.getGateOverrides`/`putGateOverride`; a later push needs a fresh override) — the same `approval:
{approvedBy, approvedAt}` shape X9 already uses for a run's authorisation, not a new mechanism — which immediately
re-posts the check and comment as resolved rather than waiting for the next push. The override is never stored on
the `TriageEvent` itself (that log is append-only): the Triage page cross-references `prNumber`+`sha` against the
overrides endpoint at render time, the same way it already cross-references an agent tag against a finding id.
**Known gap**: `undetectedPrivileged` can only ever fire once the incremental scan also runs the blue/X7 detection
check (today it only runs the static analyzers — see B50); until then, that trigger is configurable but inert.

### Reports (`report.ts`, `/api/security/report`)
`format=html` (print-ready; use the browser's Save as PDF), `format=sarif` (SARIF 2.1.0 with CWE tags and GitHub's `security-severity`,
for code scanning and other tools), `format=json`. Push access only. All text is HTML-escaped (package names, paths and advisories
are untrusted), only `https` links are emitted, no secret value appears, and the HTML is served with a locked CSP (no scripts at all).

#### Organisation-level dashboard (`src/lib/org/dashboard.ts`, `/api/org/dashboard`, `/org`, Z2)
Aggregates every repository a GitHub organisation has connected, in one view: each repo's grade, its existing safety-score
trend (B52: a proxy for crown-jewel exposure, not computed from the graph), recent agent-authored activity (Z0, trailing
24h) and any security-gate (Z1) block still pending a human override. Limited to the organisation's own GitHub owners and
admins (`authorizeOrg`, checked with the viewer's own token against `/user/memberships/orgs/{org}`) — an existing GitHub
role, not a new one this app invents, so a maintainer who can push to one connected repo never sees another repo's
aggregate state for free. Never exposes a finding's own title, path or reason; only counts and a grade.

### Continuous-assurance report (`src/lib/security/compliance.ts`, `format=compliance`, Z3)
An auditor-facing report over a chosen period (`from`/`to`, default last 90 days), listing every authorised run that
happened — white-box, gray-box and red-team verify-by-simulation runs, and an external CI run (X9) — never a security
scan itself, so it exists even for a repo that was mapped but never scanned. Each run's hash-chained audit log (X0) is
kept past the run's own result (B19: `StoredRun`, `Persist.putRun`/`getRun`/`listRuns`) and is **re-verified from its
own cited head on every report request**, not trusted because it is in storage; a tampered or truncated log is called
out by name, and the rest of the report still renders. A range-only run (verify by simulation) states plainly that no
approval was needed, by construction — it only ever touches a simulated copy; a CI-runner run states the real,
OIDC-proven actor and when. What each run currently backs is a count by verdict, filtered live from the repo's own
findings by `simulation.runId` — never a finding's title, path or reason. Push access only, same locked CSP as every
other HTML report.

### Trend (`trend.ts`)
Each scan is compared with the previous one by stable finding id: **new**, **fixed**, and the safety score over the last 30 scans.
Re-scanning the same commit replaces its point. History lives inside the stored scan; no extra tables.

## S3: other sources, and live testing from your own CI

### GitHub's own alerts (`github-alerts.ts`)
Each scan also asks GitHub for open **Dependabot**, **code scanning** and **secret scanning** alerts. Every source reports its own
status, so you see "Dependabot 4 · code scanning not switched on · secret scanning needs a permission", never a silent empty list.
An alert about a package our own scan also found is merged into that finding ("also confirmed by Dependabot"), not duplicated.
GitHub's secret-scanning API returns **the secret itself**: it is never read into a finding, and tests assert it appears nowhere we
store, show or export.

**One-time setup (only the App's owner can do this).** The App was created read-only for contents, actions, deployments, checks and
metadata. To read alerts, open the App's settings > Permissions & events > Repository permissions and set **Dependabot alerts**,
**Code scanning alerts** and **Secret scanning alerts** to *Read-only*, then accept the updated permissions on each installation
(GitHub shows a banner and emails the installation owner). Availability is GitHub's: Dependabot alerts must be enabled on the
repository; code and secret scanning are free on public repositories and need GitHub Advanced Security on private ones. Until
then, the panel says exactly which it is.

### SARIF import (`sarif-import.ts`, `POST /api/security/import`)
Any tool that writes SARIF (Semgrep, CodeQL, Trivy, ZAP, Nuclei, gitleaks, Checkov…) can feed the same map. Reports are untrusted:
5 MB cap, 2000 results, parsed defensively (never throws, counts what it skipped), absolute or `..` paths refused, URL query
strings and fragments removed (they can carry tokens), secret-shaped text redacted, code snippets ignored. A new report from a tool
replaces that tool's previous one; imports survive re-scans; an imported report can be removed (`DELETE`, maintainers only).
A finding about a URL (live testing) is its own category, is not placed on the map, and has no GitHub file link or code excerpt.

### Authentication for CI: GitHub Actions OIDC (`oidc.ts`)
A workflow cannot use a browser session, and a long-lived token would be a secret to leak. Instead the run asks GitHub for a
short-lived signed token naming its repository, and presents it as `Authorization: Bearer`. We verify: RS256 signature against
GitHub's published keys (cached, one rate-limited refetch on an unknown key id), issuer, **audience = this service**, expiry, and
that `repository` matches the repository being imported into, so a workflow can only ever import into its own repository.
`alg: none`, HS256 "algorithm confusion", tampered payloads, wrong audience/issuer, expired and unknown-key tokens are all refused
(unit and e2e tested, with a mock issuer that signs with a real key). CI can add reports; it cannot delete them.

### Live testing: the boundary, as built (`ci.ts`)
We do **not** run attack traffic from our servers. The app generates a GitHub Actions workflow (Settings of the security page >
"Add live testing to your CI") that runs **Nuclei in your repository, on GitHub's runners, against a staging site you name**, then
uploads the SARIF with the OIDC token. It is safe by default: manual or weekly only (never on pull requests, so no stranger can
trigger it or obtain an identity token), refuses to run until `SECURITY_TEST_TARGET` is set to an https URL and
`SECURITY_TEST_CONFIRM_OWNER` is `yes`, skips intrusive / fuzzing / brute-force / denial-of-service templates, is rate limited,
disables out-of-band callbacks to third-party servers, and pins the scanner image by digest. Our own pipeline analyzer is run over
the generated YAML in a test, so the workflow we hand out never trips our own rules. Nuclei downloads its community templates at
run time (unpinned); pin them with `-t` if you need a fully reproducible run.

## S4: standards, AI explanations, passive checks on a verified domain

### Standards views (`owasp.ts`)
Findings are grouped by **OWASP Top 10 (2021)** and by **CWE**, in the panel and in the report. Built-in analyzers tag their own OWASP
category; imported findings (SARIF, GitHub alerts) are mapped from their CWE using OWASP's published lists. All ten categories are always
shown. **A04 Insecure Design and A09 Logging and Monitoring are marked "not assessed"**: a scan of a repository cannot judge them, and
showing them green would be a lie. "None found" and "not assessed" are different statements and look different.

### AI explanations (`explain.ts`, `POST /api/security/explain`)
"Explain this in plain English" writes a summary, how it could be abused here, ordered fix steps and a rough effort, from the finding's
own facts: never source code, never a secret's value. Safeguards: repository-derived and advisory text is **untrusted data** (quoted
inside JSON under a system prompt that says so); a private repository **never** uses a free-tier model (gateway only); the answer is
schema-validated; links and markup are stripped; and **any CVE/GHSA/CWE id or version number in the answer must appear in the facts we
gave it, or the whole answer is discarded**, which stops invented advisories and invented "upgrade to 9.9.9" advice. Results are cached
per finding and model. With no key it says so and the written reason and fix remain. Maintainers only, rate limited, bot-checked.

### Passive checks on a verified domain (`passive/`)
About 25 ordinary requests to a domain a maintainer registers: the home page (redirects on that exact host only), the TLS certificate
(trust, expiry, key, protocol), plain HTTP, security headers (HSTS, CSP, nosniff, framing, version disclosure), cookies (Secure,
HttpOnly, SameSite), CORS reflection, OPTIONS/TRACE, a dozen well-known file paths, and SPF/DMARC when the domain receives mail.
**No attacks, no logins, no guessing, no fuzzing.**

The safety model, because a server that fetches user-typed hostnames is an SSRF risk and an abuse risk:
- **Ownership first, every time.** A random token must be in a DNS TXT record (`_mission-control-verify.<domain>`) or at
  `/.well-known/mission-control-verify.txt` on that exact host. It is re-proved at the start of **every** run, so a domain that changed
  hands cannot be tested by its previous claimant. Nothing is sent to an unproven domain (e2e-tested by counting requests the target receives).
- **Public addresses only.** We resolve the name ourselves; if **any** returned address is private, loopback, link-local, cloud-metadata,
  carrier-grade, multicast or reserved (including IPv4-in-IPv6 and transition forms), the host is refused. The connection uses the address
  we validated, so DNS cannot change its answer afterwards (rebinding).
- **Bounded.** Standard ports, no IP literals or credentials in URLs, no redirects off the host, no compression, 8 s timeouts, 8 KB caps,
  a pause between requests, at most 5 domains per repository, one run per domain per 5 minutes, a fixed User-Agent that says who we are.
- **Nothing sensitive kept.** Exposed files are detected by a content *signature* (so a single-page app that answers 200 to every path is
  not reported) and the content is discarded. Only "this file is readable" is recorded, never what is in it. Cookie values are never kept.
Validated against the real network on a real site (`sw-digital-twin.nexstaq.com`): 23 requests in 4.5 s, one accurate finding.

### Not yet (S4)
Subdomain discovery; deeper TLS probing (legacy protocol and cipher enumeration); checking a site behind
authentication; AI that sees code (deliberately off: sending source to a model is a separate decision).

### Not yet (S3)
Passive checks (TLS, headers, cookie flags, exposed files) against a domain whose ownership we have verified; importing other
formats (CycloneDX/SPDX SBOMs); webhooks so a GitHub alert shows up without a scan.

## Scheduled re-scans
A maintainer (push access) can switch on **Every day** or **Every week** under "Scheduled scans" on the Security panel. It is off by default
and can be switched off at any time.
- One Vercel Cron job (`vercel.json`, 04:17 UTC daily) calls `GET /api/cron/rescan`. It does nothing unless `CRON_SECRET` is set and the
  request carries `Authorization: Bearer <CRON_SECRET>` (Vercel adds this itself). With no secret the route answers 503 to everyone.
- Each run scans the repos that are due (oldest first, at most 5 per run, none started in the last ~100 s of the time budget), using the
  same code as the Scan button (`scanAndStore`). The repo is read with the GitHub App's installation token, so the App must stay installed
  for a private repo; the signed-in user's token is never stored.
- After the scan, each **verified** domain is re-checked with the same function as the Check button, so ownership is re-proved first.
- One repo failing never stops the others. The outcome (time, ok/failed, a short message) is written back and shown on the panel.
- On the Hobby plan Vercel runs crons at most once a day, so "daily" is the finest cadence.
Not built: notifications when a scheduled scan finds something new (the delta shows on the page), and automatic switch-off after repeated failures.

## Not yet (overall)
Git history scanning (a secret removed from HEAD is not found), real taint tracking across functions and files (rules look at one
call at a time), Java/Go/Ruby/Rust code rules, Rust/Java/Ruby dependency reachability, OSV rate-limit retry, and a
true server-side PDF (use the browser's Save as PDF).

## Verify by simulation (X4)
A maintainer can try each code finding against a simulated copy of the system from the Security page: can an outside request reach it, what does it reach, and, only if they allow reading
source, is there visible protection in the code. The verdict sits on the finding as evidence (it reorders "fix first", never a severity or the score) and never carries source. Full
description, limits and the privacy rules: `docs/SIMULATION.md`, section X4.

## Testing
Unit: each analyzer, mapping, scoring (`src/lib/security/**`). Real OSV was used once by hand to validate parsing and scores
(it exposed duplicate advisories, now merged). E2E: `e2e/vulnerabilities.spec.ts` against a mock OSV and a fixture repo whose secrets
are assembled at run time, so no key-shaped string is ever committed.
