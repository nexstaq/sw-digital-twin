# Mission Control for Code

Point it at a GitHub repository. It reads the code, CI/CD and infrastructure files and draws a **live, zoomable map** of how the software is built, shipped and run. Each part of the map glows by health (nominal, degraded, failing, unknown), like a launch control room. Click a part to go one level deeper, down to files, jobs and individual errors.

It also checks the repository for security problems: vulnerable dependencies, leaked secrets, risky code and pipeline settings, container issues, and (for sites you prove you own) the live site's TLS, headers and cookies.

Live at <https://sw-digital-twin.nexstaq.com>. There is a no-sign-in demo at `/demo`.

## What it does

| Area | What you get |
|---|---|
| **Map** | Delivery flow, services and infrastructure derived from workflows, Dockerfiles, package manifests and code. Five lenses: Overview, Flow, Ops, Risk, Tour. Every node shows its evidence and a confidence badge. |
| **Simulate** | A sixth lens: click any block and watch a request, a queue hand-off or a change going through the pipeline pass through it step by step, in plain English, engineer or security voice. Then break something and see which blocks the real health rules would turn red. A simulated copy: nothing is sent anywhere, and the real verdict is never replaced. |
| **Verify by simulation** | On the Security page, or its own Simulation page with a pre-flight screen and a replay: tries each code finding against a simulated copy of the system. Can an outside request reach it, and what does it reach then? It also tests access control from the outside (roles, who owns what, sessions, attempt limits, steps) for weaknesses that imported reports describe, checks whether the data worth protecting could be reached at all from the public surface with no credentials, and checks whether the health engine would even notice any of it happening, with a concrete suggestion for each miss. With source (only if you allow it) it looks for protection already in the code, downgrades likely false alarms, and proposes patches as diffs to read. Evidence, not proof: it reorders the fix-first list and never changes a severity or the score. |
| **Triage** | Its own page: every finding ranked by one score (severity, reachability and whether the health engine would notice it, never changing a severity or the score), findings on the same attack chain grouped together with the route shown on the map, click-through to the full deep dive. |
| **Health** | GitHub Actions and Deployments, plus Sentry, Vercel and OpenTelemetry (OTLP) connectors, mapped onto the nodes. Go / No-Go verdict judged against error rate, latency and request volume, each against its own learned baseline; blast radius; incident replay across every connected source. A signed alert webhook fires on a verdict transition, and sustained failure auto-pauses that repo's own scheduled re-scan until a maintainer turns it back on. |
| **Plain English** | Optional AI descriptions and "ask the map" questions. Private repos never go to the free dev key. |
| **Security** | Dependency advisories with reachability, secrets, code rules, pipeline and container checks, attack paths, OWASP and CWE views, SARIF import, GitHub alerts, trend over time, printable report, and an auditor-facing continuous-assurance report over a chosen period with its audit chain independently re-verified. |
| **Live site checks** | Passive TLS, header, cookie, exposed-file and email-DNS checks, only after you prove domain ownership, and re-proved on every run. |
| **Authorised CI testing** | Two GitHub Actions workflows you generate, review and enable yourself, that run on your own runner against your own staging site: a live scanner test (Nuclei, gentle by default) and an authorised simulation test (does a private route answer anonymously? which routes are actually live?). Both need an explicit confirmation variable, run manual or weekly only, never on a pull request, and authenticate with GitHub's own short-lived OIDC token. This service never sends a request to your site itself. |
| **Scheduled scans** | Opt-in daily or weekly re-scans (and re-checks of verified domains) from a Vercel Cron job. |
| **Incremental re-analysis** | A push to the default branch re-scans only the files it touched (not the whole repo), replacing just their own findings and reporting the blast radius on the map. A pull request gets the same scan (without touching main's record), a GitHub check, and — only when something new was found — a PR comment with the triage detail and a link back to the app. The Triage page shows every one of these as a live, auto-updating feed, no reload needed, tagging which commits and PRs an AI coding agent (Claude Code, Copilot, Cursor, Devin, or one you name yourself) authored. An opt-in, configurable gate can fail that check for an agent-authored PR that crosses a threshold you set; a human can always override it, logged. The map itself glows where an agent just worked, coloured by verdict, fading over a window you choose. An organisation dashboard aggregates every connected repo's grade, trend, agent activity and pending gate overrides in one view, limited to the org's own GitHub owners and admins. An agent platform that never opens a GitHub PR can trigger the same scan directly, with a maintainer-issued, revocable token. |
| **Sharing** | Read-only share links, an embeddable README badge, and a browser extension that adds a "View Twin" button on github.com. |

Design notes and decisions live in [`docs/`](docs): [PLAN](docs/PLAN.md), [INGEST](docs/INGEST.md), [HEALTH](docs/HEALTH.md), [CONNECTORS](docs/CONNECTORS.md), [AUTH](docs/AUTH.md), [SECURITY](docs/SECURITY.md), [SECURITY-ANALYSIS](docs/SECURITY-ANALYSIS.md), [BACKLOG](docs/BACKLOG.md) (open work), [SIMULATION](docs/SIMULATION.md) (simulation and adversary-emulation agents). Build prompts: [PROMPTS](docs/PROMPTS.md), [PROMPTS-SECURITY](docs/PROMPTS-SECURITY.md), [PROMPTS-SIM](docs/PROMPTS-SIM.md), [PROMPTS-PLATFORM](docs/PROMPTS-PLATFORM.md) (the Triage dashboard, live and org-wide, and the live-agent security platform), [PROMPTS-TELEMETRY](docs/PROMPTS-TELEMETRY.md) (real-telemetry detection, alerting and a guardrail).

## Run it locally

Requires Node.js 22 or later.

```bash
npm install
cp .env.example .env.local   # every variable is optional; see below
npm run dev                  # http://localhost:3000
```

With no configuration it works on public repositories using rule-based descriptions and files under `.data/` for storage. Paste a public `owner/name` on the home page, or open `/demo`.

> After running `npm run build`, delete `.next` before starting `npm run dev` again; the two share that folder and a stale build makes the dev server reload endlessly.

### Configuration

All settings are environment variables; [`.env.example`](.env.example) documents each one. The common ones:

| You want | Set |
|---|---|
| Higher GitHub rate limits for public repos | `GITHUB_TOKEN` |
| Sign-in and private repos | a GitHub App: `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `SESSION_SECRET`, `APP_URL` (see [docs/AUTH.md](docs/AUTH.md)) |
| Instant updates | `GITHUB_WEBHOOK_SECRET` |
| AI descriptions | `AI_GATEWAY_API_KEY` (production) or `GOOGLE_GENERATIVE_AI_API_KEY` (dev, public repos only) |
| Durable storage | `DATABASE_URL` (Neon Postgres). Without it: files locally, memory on Vercel |
| Scheduled scans | `CRON_SECRET` |
| Runtime signals | `SENTRY_*`, `VERCEL_*`, `OTLP_INGEST_KEY` (see [docs/CONNECTORS.md](docs/CONNECTORS.md)) |

## Scripts

| Command | Does |
|---|---|
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build and server |
| `npm test` | Unit tests (Vitest) |
| `npm run e2e` | End-to-end tests (Playwright) against a production build and a mock GitHub. Hermetic: no network, no real credentials. Builds into `.next-e2e`, so it is safe while `npm run dev` is running |
| `npm run lint` | ESLint |
| `npm run ext:build` / `ext:zip` | Build or package the browser extension in [`extension/`](extension) |

## Deploy

Deployed on Vercel. Connect the repository, add the environment variables above, and (for persistence) add Neon through the Vercel Marketplace. [`vercel.json`](vercel.json) registers the daily cron job for scheduled scans; set `CRON_SECRET` so it can run.

## How it is built

Next.js (App Router, TypeScript), React Flow with ELK for the map, Zustand for client state, Neon Postgres or files for storage, and the AI SDK for the optional language layer. Analysis is deterministic first (parsers and detectors); a model only describes what was found. Only graph structure and findings are stored, never source code or the value of a secret.

Security and safety notes, including the rules for testing a live site, are in [docs/SECURITY.md](docs/SECURITY.md) and [docs/SECURITY-ANALYSIS.md](docs/SECURITY-ANALYSIS.md).

> This repository's `AGENTS.md` warns that this Next.js version differs from older releases. When changing framework code, read the matching guide under `node_modules/next/dist/docs/` first.
