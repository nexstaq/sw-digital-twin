# Live health (P4)

Nodes stop being grey when a live source is connected. Today that source is GitHub (Actions + Deployments), with zero setup for public repos.

## How it flows

```
GitHub ── webhook ──► /api/webhooks/github ── verify HMAC ── poke(repo) ─┐
                                                                          ▼
Browser ◄── SSE ◄── /api/health/stream?repo= ◄── wakes on poke, or every 20s ── fetchSignals() ── GitHub REST
   │
   └─ applyHealth(graph, signals)   (pure, in the browser; same function will drive replay in P6)
```

- `src/lib/github/api.ts`: reads runs (default branch), jobs for each workflow's latest finished run, deployments + their latest status. About 3 + workflows + deployments requests per refresh.
- `src/lib/health/engine.ts`: pure `applyHealth(graph, signals, now)`. Same inputs, same output; it never mutates its input.
- The server stores no signals. Streams share one fetch per repo per 15s per instance (`signals.ts`).

## What turns a node red / amber

| Node | Failing | Degraded | Nominal | Unknown |
|---|---|---|---|---|
| Workflow | latest finished run on the default branch failed / timed out | pass rate < 80% of last 20, or one commit both passed and failed (flaky) | otherwise | no finished runs |
| Job | its step failed in the latest finished run (names the step, links the job) | | passed | not present in that run |
| Environment | latest deployment failed / errored | < 70% of recent deploys succeeded | otherwise | no deployments |

Blocks roll up from their children (`rollup.ts`). Cancelled / skipped runs and PR branches are ignored. Staleness (> 30 days quiet) is shown as a reason, not as a colour. A node with no matching signal stays **unknown**, never green.

## Security rules (important)

- **Anonymous viewers get public repositories only.** The stream first checks the repo without any credentials. A shared `GITHUB_TOKEN` or the App's installation token is only used afterwards, for rate limit. So tokens can never reveal a private repo to a visitor.
- Private repos need sign-in (GitHub App user authorization, see docs/AUTH.md). A signed-out visitor is refused with a clear message.
- Webhooks are rejected unless `X-Hub-Signature-256` matches (constant-time compare). With no `GITHUB_WEBHOOK_SECRET` the endpoint answers 503.
- Stream concurrency is capped per instance (60). The scan endpoint is capped separately (2).

## Setup

### Public repos (nothing to do)
Paste a repo at `/scan`. 60 GitHub requests/hour per server IP unauthenticated; set `GITHUB_TOKEN` to get 5,000.

### Webhooks for instant updates
1. Create a random secret: `openssl rand -hex 32`. Set it as `GITHUB_WEBHOOK_SECRET`.
2. In the repo (Settings, Webhooks) or the App: payload URL `https://<your-host>/api/webhooks/github`, content type `application/json`, the same secret.
3. Events: Workflow runs, Workflow jobs, Deployment statuses, Check runs, Pushes, Pull requests.

Local testing: expose the dev server with a tunnel, or sign a request yourself (HMAC-SHA256 of the raw body with the secret, sent as `X-Hub-Signature-256: sha256=<hex>`).

### Incremental security re-analysis on push (Y1)
A `push` to the repository's **default branch** (`src/lib/github/webhook.ts`'s `pushDiff()`; a feature branch is ignored) re-analyzes only
the files that push's own commits touched, not the whole repository: `src/lib/security/incremental.ts`'s `runIncrementalScan()` re-runs
the static analyzers over exactly those files, replaces only their own-analyzer findings (`mergeIncremental()`, the same
replace-by-key shape as `mergeImport()`, keyed by path instead of import source — an imported report always survives untouched).
One own-analyzer finding is deliberately excluded from that replace too: an exposure finding (`CODE/no-auth-seen`, "accepts
writes with no auth check") needs the whole repo's file list to rule out a middleware living in a file the diff never
touched, which the incremental pass cannot see — so an existing one on a touched path is left exactly as it is, never
silently reported as fixed. It also reports the blast radius (`blastRadius()`, the same traversal the map's own impact highlight already uses) so a later pass can scope the
simulation agents (X4-X6) to what the diff could actually have affected. Needs a previous scan and a saved map to diff against; without
either it is a no-op and a later full scan (the Scan button, or the scheduled re-scan) catches up. Runs inline in the webhook response
(`maxDuration = 100`): a slow delivery can show as a timeout in GitHub's own delivery log, but the scan still finishes and is stored.

### A check run and a PR comment for the incremental result (Y2)
A `pull_request` delivery (`opened`, `synchronize` or `reopened` — never `closed` or a label/assignment change;
`src/lib/github/pull-request.ts`'s `prEvent()`) reads the PR's current diff from GitHub's own files API (`prFiles()`, since unlike
`push` the payload carries no file list) and runs the same incremental scan **without persisting it**
(`runIncrementalScan(..., { persist: false })`): a PR's branch is speculative, never main's own record of truth, so its result is
computed and reported but never overwrites the repository's stored findings or trend.

Either way — a `push` to the default branch, or a `pull_request` — the result becomes a GitHub Check Run
(`src/lib/github/checks.ts`'s `upsertCheckRun()`: success if nothing new, `neutral` if something was found and the security
gate (Z1, below) did not block it, `failure` only when it did), looked up by sha first so a redelivered webhook updates the same
check rather than creating a second one. A PR additionally gets a comment, but **only when something new was found, or the gate
blocked it** (`upsertPrComment()`): the triage headline, the attack chain(s) involved (in their own already-written, plain-English
words), and a link to `/triage?repo=` for the full detail — never source, a patch, or a secret value. A later push to the same PR
updates that same comment (found by a marker, `<!-- mission-control-triage -->`) instead of leaving a trail of duplicates.

### A live map overlay (Z4)
On `/scan` itself (not a separate page), a block an agent recently touched glows with a small, distinct badge — separate from
the health-state glow it already has — coloured by its current security verdict: `clean` (a push with nothing new or something
fixed), `review` (a PR: nothing is merged yet, so nothing is confirmed either way), `at-risk` (a push that introduced something
new). `src/lib/security/overlay.ts`'s `marksFrom()` derives this straight from the same `TriageEvent` log Y3 already streams
(`affectedNodes`, the blast radius Y1 already computes) inside a configurable window (5/10/30 minutes, a per-viewer `localStorage`
preference, not a server setting); `propagateToAncestors()` climbs ancestry the same way an "impact" highlight already does, so a
touched route or file still glows at whatever drill level is open, not only when zoomed all the way in. The badge pulses via the
same `.pulse-ring` CSS class `StatusRing` already uses, including the same `prefers-reduced-motion` rule that turns the pulse into
a plain static ring without losing the information. Needs push access (the live feed it is built from is maintainer-only, like
the rest of the Triage data): an anonymous or lower-access viewer sees the ordinary map with no overlay, not an error.

### A direct webhook for agent platforms that skip GitHub (Z5)
For a local agent run or a platform with no GitHub PR of its own: a maintainer mints a revocable token on the Triage page
(`AgentTokenPanel`, `/api/agent-tokens`), then the agent's own tooling `POST`s to `/api/webhooks/agent?repo=` with that token
as a bearer credential and a body of `sha`/`agent`/`files.added|removed|modified`. Downstream it is the exact same
`runIncrementalScan()` Y1's own GitHub webhook calls, persisted exactly like a push - there is no speculative "PR" concept
here, since the change already happened for real against the named repo. A wrong token, a missing one and a revoked one all
get the identical 401, same no-probing discipline as every other secret-bearing endpoint in this app; the secret is shown
once at creation and never logged or echoed back. The live feed labels an entry this way reported "directly, not via
GitHub", via `TriageEvent.source`.

### Real-time detection, alerting and a guardrail (T0-T3, `docs/PROMPTS-TELEMETRY.md`)
`runtimeHealth()` now also judges request VOLUME against its own EWMA baseline (T0, closing B38), catching a flood
of ordinary, error-free reads (read amplification, scraping) that error rate and latency alone cannot see - never
escalating to `failing` on volume alone, since more traffic is not by itself proof of an incident. Replay
(`signalsAt`/`sampleFrames`/`findIncident`) was confirmed (T1) to already reconstruct a real, mixed-vendor incident
correctly - a bad Vercel deploy, then Sentry errors, then OTel error rate - across every signal kind this app
ingests, not just one source. A maintainer can configure a signed outbound alert webhook (T2, `AlertWebhookPanel`,
`/api/alert-webhook`) that fires once per verdict transition, wired at OTLP ingestion (the one source this app
actually persists as history today); and a transition into `failing` auto-pauses that repo's own scheduled re-scan
(T3, reusing `Schedule`, never a new mechanism), so a system already on fire is not also repeatedly hammered by
automated scanning, with the alert that explains the pause arriving in the very same request.

### GitHub App (private repos, sign-in, checks and PR comments)
Register at https://github.com/settings/apps/new (or paste the manifest below at `https://github.com/settings/apps/new?` via the manifest flow).
Everything is read-only **except** `checks` and `pull_requests`, which Y2 (above) needs to post a check run and a PR comment — an
existing installation will be asked by GitHub to accept this permission update.

```json
{
  "name": "Mission Control for Code",
  "url": "https://YOUR-HOST",
  "hook_attributes": { "url": "https://YOUR-HOST/api/webhooks/github" },
  "redirect_url": "https://YOUR-HOST/repos",
  "callback_urls": ["https://YOUR-HOST/api/auth/callback"],
  "request_oauth_on_install": true,
  "public": false,
  "default_permissions": {
    "metadata": "read", "contents": "read", "actions": "read",
    "deployments": "read", "checks": "write", "pull_requests": "write", "security_events": "read"
  },
  "default_events": ["workflow_run", "workflow_job", "deployment_status", "check_run", "push", "pull_request"]
}
```

Then set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. `tokenFor()` mints installation tokens (RS256 JWT, cached until 5 minutes before expiry) and falls back to `GITHUB_TOKEN`.

## Not done yet

Sign-in, the install flow, the repo picker, private-repo scanning with an installation token, and stored health history all landed (docs/AUTH.md, docs/CONNECTORS.md). Still open (see docs/BACKLOG.md):

- **Shared queue (B2)**: the bus (`src/lib/github/bus.ts`) is in-process. On several instances a webhook only wakes streams on the instance that received it; the others catch up within 20 s. Swap in Vercel Queues or Redis behind `bus.ts`.
- **Code scanning alerts as a health signal**: S3 reads them for the security view only.
- **The App token path** (minting installation tokens) is unit-tested with a generated RSA key and a mocked GitHub, not exercised against a live App in tests.
- Several sources for one node: the worse state wins and every source explains itself (by design).
