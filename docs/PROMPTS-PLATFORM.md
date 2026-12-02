# Commercial differentiation: the Triage dashboard, and the live-agent security platform (Y0 to Y3, Z0 to Z5)

Third prompt set, continuing after `docs/PROMPTS.md` (P0 to P7), the security work (S1 to S4), and the simulation
agents (H0, X0 to X10). Run in order within each series; see "Sequencing" below for what can run in parallel.
Read `docs/SIMULATION.md`, `docs/SECURITY.md` and `docs/BACKLOG.md` first — almost everything here is a *recombination*
of what X0-X10 already built (reachability, detection coverage, the audit chain, the live map), not new primitives.

## Why this set exists

The map, the scanner and the simulation agents are each things other tools already do separately. Two things are not
on the market today, in combination:
1. **Triage that tells you which of a pile of findings actually matter** — reachable, chainable to a crown jewel, and
   whether anything would even notice — rather than a flat severity-sorted list. X6 and X7 already compute this data;
   nothing surfaces it as the headline.
2. **A live, visual record of what an AI coding agent just did, with its security consequence shown on the same map,
   as it happens** — not a scheduled scan, not a CI step you have to go check. Nobody ships this combination.

The Y series (one Triage dashboard, built static then made live, plus the incremental trigger behind it) is the
near-term, low-risk build: it only recombines and re-triggers things that already exist, faster and more visibly.
The Z series (agent-authorship, a security gate, org-level and compliance views, the live map overlay) is the
differentiator pitch itself, and depends on Y existing first. Y0 can ship alone and be useful immediately; nothing
in Z is buildable before Y1/Y2 exist.

## Sequencing

```
Y0 (Triage dashboard, static) ─────────────────────────────────────────┐
                                                                        │
Y1 (incremental scan) → Y2 (PR check/comment) → Y3 (make it live) ─────┤
                                                       │                │
                                            Z0 (agent-authorship tag)   │
                                                       │                │
                       ┌───────────────────────────────┼────────────────┘
                       ▼                               ▼
          Z4 (map overlay, reuses Y3+the map)   Z1 (security gate)
                                                       │
                                          Z2 (org dashboard) · Z3 (compliance report) · Z5 (any-agent webhook)
```

- **Y0 is independent.** Build and ship it first, in parallel with anything else, on its own: it needs no new
  infrastructure, only a new page over data X6/X7 already produce. Build it as its own route from day one (see Y0)
  so Y3 and Z2 extend it rather than replace it.
- **Y1 → Y2 → Y3 are sequential**: Y2 needs Y1's result shape; Y3 (which upgrades Y0's page to live) needs Y1/Y2
  actually producing events to show.
- **Z0** is cheap and can start as soon as Y1's webhook ingestion exists, in parallel with Y2/Y3.
- **Z4** is the best demo material (the map visibly "lighting up" as an agent works) and should be prioritised as
  soon as Y3 exists, likely before Z1-Z3.
- **Z1, Z2, Z3, Z5** are each independently buildable once Y0-Y3 and Z0 exist, and can run in parallel with each other.

---

## Y0: The Triage dashboard — a dedicated page, ranked chains, deep-dive on click

Shipped: `src/lib/triage/engine.ts` (the reusable, domain-agnostic ranking core), `src/lib/security/triage.ts` (the
security adapter), the `/triage` page (`src/components/twin/TriageView.tsx`). See `docs/SECURITY-ANALYSIS.md`.

```
A new, dedicated page (`/triage?repo=`), not a section bolted onto the Security page: one ranked list of findings,
grouped into CHAINS (a chain is a path from a public entry point to a crown jewel, reusing
`attackPaths()`/`pathHighlight()` from paths.ts — findings that sit along the same chain are shown together, not as
unrelated rows). This page is the foundation Y3 later makes live and Z2 later makes org-wide: build it as its own
route from the start, with its own URL, so neither of those is a rebuild.
Compute a triage score per finding from signals that already exist and are already computed, never a new heuristic
invented from nothing:
 - severity (existing)
 - reachable from the public surface with no credentials, and whether it reaches a crown jewel (X6's redteam verdict:
   `confidence: "medium"` = crown reached)
 - whether the health engine would notice it happening (X7's blue coverage: `outcome: "missed"` raises the score,
   "detected" lowers it)
 - confirmed vs not-reproduced vs mitigated (X4/X5's own verdicts)
Each chain and each row is clickable and drills in, the same "click to deep-dive" pattern X8 already established:
clicking a chain highlights it on an embedded map (reuse `setHighlight`/`pathHighlight`, no new renderer); clicking
a finding inside it opens the existing `FindingPanel`, or X8's reachability replay when the finding came from the
red-team or blue checks. Each row states its reasons in plain language ("reachable with no credentials, reaches the
crown jewel, and the health engine would not notice"), citing the same audit-log steps the underlying verdict
already cites: no new unverifiable claim gets introduced by combining old ones.
Do not change `priority()`/`posture()` or the safety score: this is a new, separate ranking, same principle as X4-X7
("a verdict is evidence, not proof; it reorders, it never changes severity or the score").
Add an export: a "triage briefing" (reuse report.ts's HTML/escaping conventions) a maintainer can hand to a pentest
or security team — the ranked chains, the reasons, and nothing that was not already safe to put in the existing
report (no source, no secrets, no patches).
Acceptance: on the existing e2e fixtures (acme/vault, the X6/X7 test graphs), the triage order matches hand-computed
expected order from the known ground truth (reuse golden.ts's cases, X10); clicking a chain and a finding reaches
the right existing detail view in an e2e test; the export contains no source or secret text (reuse the existing
report redaction tests); the safety score and every existing verdict are byte-identical before and after this
feature runs. Mobile at 390px, same bar as every other page in this app.
```

## Y1: Incremental, diff-scoped re-analysis

Shipped, for the static analyzers: `src/lib/security/incremental.ts` (`runIncrementalScan`, `mergeIncremental`),
`src/lib/github/webhook.ts` (`pushDiff`), wired into `src/app/api/webhooks/github/route.ts` on every `push` to the
default branch. See `docs/HEALTH.md`. **Not done**: X4-X6 (whitebox/gray-box/red-team) are not yet scoped to the
blast radius this already computes — that extension is tracked as its own backlog item (B50) rather than folded in
here, since it touches each agent's own internals and deserves its own pass.

```
On a push or pull-request webhook (reuse the GitHub App webhook verification already built for S1-S4's alert
ingestion, or the OIDC pattern from S3/X9 if the trigger is a workflow run), compute the changed files from the diff
and the SMALLEST set of map nodes and findings that could be affected: the changed files' own nodes, plus anything
the graph's edges say depends on them (reuse the existing graph edge traversal already used for blast-radius/impact
elsewhere in this app — do not write a second one).
Re-run only what that blast radius touches:
 - the static scanners (S1-S4 analyzers) on the changed files only, merged into the existing FindingSet the same way
   a normal rescan already merges (reuse `mergeImport`-style replace-by-source logic, not a wholesale rescan)
 - the white-box, gray-box and red-team checks (X4-X6), scoped with `only`/a path filter to the affected routes and
   weaknesses only (whitebox's `VerifyInput.only` already exists for this; extend gray-box and red-team similarly)
 - the blue observer (X7), scoped the same way
Produce one `IncrementalResult` per webhook event: what changed, what was re-checked, what is new/changed/fixed
since the last check, and the triage score (Y0) for anything new.
Acceptance: on a fixture repo with a known baseline, a diff that adds one new unauthenticated route produces exactly
the new finding and re-triages it, without re-running or re-citing anything for files the diff did not touch (assert
on the audit log / call count, not just the output); completes in a bounded, asserted time budget for a small diff
(define the number once real data exists; start from "under the time a GitHub Check typically waits before timing
out," a few minutes at most, and work down from there).
```

## Y2: A GitHub check and PR comment for the incremental result

Shipped: `src/lib/github/checks.ts` (`upsertCheckRun`, `upsertPrComment`), `src/lib/github/pull-request.ts`
(`prEvent`, `prFiles`), wired into the webhook route for `pull_request` (opened/synchronize/reopened) alongside the
existing `push` path, both now posting a check run. Needed widening the GitHub App's permissions from read-only to
`checks: write` + `pull_requests: write` — see `docs/HEALTH.md` and `docs/AUTH.md` for the updated manifest.

```
Turn Y1's `IncrementalResult` into a GitHub Check Run (reuse the Checks API, same GitHub App identity as the
webhook) and, only when there is something new to say, a PR comment: the triage headline, the chain(s) involved, a
link back to the Triage dashboard (`/triage?repo=`, Y0) for the detail. Status: success if nothing new and nothing regressed,
neutral/action-required if something new was found, matching GitHub's own check-conclusion vocabulary. Never block a
merge from this prompt alone (that is Z1's job, opt-in); this one only reports.
Never includes source, a patch diff, or a secret value in the PR comment itself (same rule as every existing report
and share surface): link to the app for anything that needs an authenticated view.
Acceptance: a PR that introduces a new reachable, undetected finding gets exactly one check run and one comment,
once (re-pushing the same diff does not re-comment); a PR with no security-relevant change gets a success check and
no comment; the comment contains no source, patch or secret text (reuse the existing redaction test pattern).
```

## Y3: Make the Triage dashboard live

Shipped: `src/lib/security/activity.ts` (`TriageEvent`, `buildTriageEvent`, `appendEvent`), `Persist.putTriageEvent`/
`getTriageEvents` (all three adapters), `/api/security/triage/stream` (SSE, reusing the existing `poke()`/`nextPoke()`
bus), `useTriageFeed` and the Activity section on `/triage`. See `docs/SECURITY-ANALYSIS.md`. Also fixed in passing
(belongs to Y1, found while building this): the incremental merge no longer replaces an existing `CODE/no-auth-seen`
exposure finding on a touched path, since the incremental pass cannot correctly re-derive it — see `docs/HEALTH.md`.

**Acceptance gap, stated plainly**: the e2e test proves the real webhook → persist → SSE → UI → reload path end to
end, but the mock GitHub fixture (`e2e/mock-github.mjs`) serves one static commit, so there is no way to make a real
push produce a genuinely NEW finding in e2e without either mutating that shared fixture (risked destabilising the
121 other e2e tests built on its exact, fixed content) or faking the result. The "deep-links correctly" and "a new
event re-sorts the ranked list in place" sub-criteria are therefore proven at the unit level (the event carries the
right ids; `reload()` is called on every event, which is what makes the existing ranked-list memo re-sort) rather
than demonstrated live end-to-end with a real new finding. A mutable e2e fixture is tracked as B51, should this gap
matter enough to close properly later.

```
The SAME page Y0 built (`/triage?repo=`), not a second page: add a chronological, auto-updating activity feed to it
— commit pushed → incremental scan ran → finding(s) found/fixed → triage verdict → simulation agent result, from
Y1/Y2 — above or beside the ranked-chains list Y0 already shows, so one page answers both "what matters right now"
and "what just happened". Reuse the existing SSE mechanism (`src/lib/sse.ts`, already used for scan streaming) for
the live tail; persist the event log per repo (a new, small Persist method — append-only, capped/rotated the same
way runtime buckets already are) so the page shows real history on load, not just what happens after it is opened.
Each feed entry deep-links the same way Y0's rows already do: a finding's panel, X8's reachability replay, or the
embedded map with the relevant block highlighted (reuse `setHighlight`, no new renderer) — one drill-down
mechanism for the whole page, not a different one per section.
When a live event changes a finding's rank, the ranked-chains list re-sorts in place rather than needing a reload:
the two halves of the page share one data model, not two.
Empty, connecting, live and disconnected states, each with a real `role="status"`/`role="alert"`, matching every
other async view in this app. Mobile at 390px.
Acceptance: Playwright test that pushes a fixture event, through the webhook, and asserts it appears in the feed via
SSE within a bounded time, deep-links correctly, re-sorts the ranked list in place, and that reloading the page
shows the same history without re-running anything; a share link never carries this feed (same rule as every other
share-exclusion test in this project).
```

---

## Z0: Tag agent-authored commits and PRs

Shipped: `src/lib/github/agent.ts` (`detectAgent`, `pushAgentSignals`, `pullRequestAgentSignals`), `Persist.getAgentAllowlist`/
`putAgentAllowlist` (all three adapters), `/api/security/agents` (GET/PUT), the `AgentAllowlist` editor and the `AgentTag`
badge on both the ranked list and the live feed on `/triage`. See `docs/SECURITY-ANALYSIS.md`.

```
Recognise when a commit or PR was authored by an AI coding agent (Cursor, Devin, GitHub Copilot workspace, Claude
Code, or a generic bot), from signals already present on the commit/PR the webhook (Y1) already receives: a
`Co-Authored-By:` trailer naming a known agent, a bot/app author identity, a PR label, or a configurable allow-list
of agent account names a maintainer adds themselves. Do not integrate with each tool's own API — recognise their
footprint on the ONE webhook surface this app already has, so adding a new agent tool later needs no new
integration, only a new pattern in one list.
Tag these distinctly on the Triage dashboard (Y0/Y3, both the ranked list and the live feed): which agent, which task/PR, at a glance.
Acceptance: a fixture commit with a `Co-Authored-By: Claude <...>` trailer is tagged; an ordinary human commit is
not; an unknown bot author is shown as "an automated commit" rather than guessed at or silently ignored; the
allow-list is maintainer-editable and takes effect without a deploy.
```

## Z1: A security gate for agent-authored PRs

Shipped: `src/lib/security/gate.ts` (`evaluateGate`, `GatePolicy`, `GateOverride`), `Persist.getGatePolicy`/
`putGatePolicy`/`getGateOverrides`/`putGateOverride` (all three adapters), `/api/security/gate-policy` (GET/PUT),
`/api/security/gate-override` (GET/POST), the `SecurityGate` policy editor and the blocked/overridden notice with
an "Override" button on the live feed. See `docs/SECURITY-ANALYSIS.md`. **Known gap**: the `undetectedPrivileged`
trigger is wired and configurable but can never actually fire yet, since the incremental scan does not run the
blue/X7 detection check (B50) — only the crown-path trigger is reachable today. The e2e suite proves the policy
editor, access control and the override's full round trip, but — for the same reason as Y3/B51 (the shared e2e
fixture serves one static commit) — does not demonstrate a real PR actually going red from a genuinely new finding.

```
A maintainer-configurable policy, per repository: require a human review, or block merge outright (a required
GitHub status check), when an agent-authored PR's (Z0) incremental triage score (Y0) crosses a threshold the
maintainer sets — specifically "a new path to a crown jewel that was not there before" and/or "a new, undetected
(X7) weakness on a privileged route" as the two built-in trigger conditions, with the threshold itself configurable.
A human can always override and approve past the gate; the override is itself logged (who, when, why) the same way
every other consequential action in this app already is (reuse the audit/approval patterns from X0/X8, not a new
mechanism).
Acceptance: a configured repo with the gate on refuses to let a qualifying PR go green until a human override is
recorded; a non-agent PR, or an agent PR below the threshold, is never gated; the override is visible on the
Triage dashboard's live feed (Y3) and cannot be forged by anyone without push access (reuse `authorizeRepo`).
```

## Z2: An organisation-level live board

Shipped: an organisation-level access model is `orgRole()` (`src/lib/auth/github.ts`, GitHub's own `/user/memberships/orgs/{org}`)
and `authorizeOrg()` (`src/lib/auth/viewer.ts`) — an existing GitHub role (organisation owner/admin), checked with the
viewer's own token, never a new role invented by this app, so a repo maintainer who is not an org admin never sees
another repo's aggregate state just because they can push to one of them. The aggregation itself is pure
(`src/lib/org/dashboard.ts`: `summarizeRepo`, `buildOrgDashboard`), fed by `listRepos` (filtered to the org) plus
each repo's own `Persist` state — findings (for the grade and the existing score trend, reusing `FindingSet.trend`,
not a second time-series store), triage events (Z0's agent tag, in a trailing window) and gate overrides (Z1, to
tell a still-pending block from an already-overridden one). Wired at `/api/org/dashboard?org=`, the `/org?org=` page,
and a link per distinct owner on the repo picker. **Known gap** (B52): "crown-jewel-exposure trend" is the repo's existing overall safety-score trend, not a
crown-jewel-specific metric — a true crown-only trend needs each repo's graph and its attack-path computation
(`securityTriage`) at dashboard-build time, which this prompt deliberately does not fetch for every connected repo
on every load; the score already caps hard at D/F the moment any finding reaches a crown jewel (see `posture()`),
so it is a reasonable proxy today, not the real thing.

```
Aggregate the Triage dashboard (Y0/Y3) across every repository an organisation has connected: one dashboard
showing which repos have agents actively committing right now, which commits are pending the Z1 gate, and a
crown-jewel-exposure trend over time per repo (reuse the existing snapshot/trend infrastructure the Health feature
already has for its own trend lines — do not build a second time-series store).
Needs an organisation-level access model beyond today's per-repo push-access check: decide and document who may see
the aggregate view of repos they do not individually have push access to (a new, explicit role, not an accidental
broadening of an existing one).
Acceptance: a person with org-level access sees every connected repo's live state; a person with push access to
only one of those repos sees only that repo's detail when they drill in, never another repo's findings or source,
tested the same way every existing cross-repo privacy boundary in this app is tested.
```

## Z3: A continuous-assurance / compliance report

Shipped: B19's storage first — `StoredRun` (`src/lib/sim/audit.ts`), `Persist.putRun`/`getRun`/`listRuns` (all three
adapters), wired at the single point where whitebox/graybox/redteam runs converge (`simulateAndStore()`) and at the
CI-runner's own plan step (`/api/security/simulate/ci-plan`, with the real OIDC-proven actor as approver). The window
each run stores is reconstructed from the run's own first audit entry, not re-derived or assumed from wall-clock time
at store time — confirmed by a drifting-clock test, since the two coincide in a naive one. Then the report itself:
`src/lib/security/compliance.ts` (`renderComplianceHtml`), `format=compliance` on `/api/security/report` (its own
`from`/`to` period, defaulting to the last 90 days; never needs a prior scan to exist, since it reports on runs, not
findings), and a "Continuous-assurance report" link on the Security page, always visible. See `docs/SECURITY-ANALYSIS.md`.

```
Generate an auditor-facing report (reuse report.ts's HTML conventions) proving continuous, authorised, scoped
testing happened over a chosen period: every run's ROE hash, its window, who approved it, what was found, what was
fixed since, sourced from the hash-chained audit log X0 already produces. This needs the audit log and its head to
actually be kept past one run's own result, which is not true today (B19) — build that storage first, as part of
this prompt, not as a separate one.
Acceptance: the report's claims are independently checkable against the stored, hash-chained log (re-verify the
chain from the report's own cited heads); the report never contains source, a patch diff or a secret value (same
redaction tests as every other report in this app); a tampered or truncated stored log is detected and the report
says so rather than silently presenting a gap as a clean period.
```

## Z4: Live map overlay — watch the system light up as agents work

Shipped: `src/lib/security/overlay.ts` (`marksFrom`, `propagateToAncestors`, `verdictFor`), `TriageEvent.affectedNodes`
(Y1's own blast radius, now carried on the feed), `useLiveActivity`, the `ActivityBadge` marker and the window
picker on `/scan`. See `docs/HEALTH.md`. A real bug found and fixed while building this: a touched node is almost
always several levels deep (a route, a file), so without climbing ancestry the badge never appeared unless a viewer
had drilled all the way down to it — `propagateToAncestors()` fixes this the same way an "impact" highlight already
climbs ancestry, and the e2e test that caught it stays in the suite.

```
On the existing architecture map (not a separate page), add a live overlay, fed by Y3's event stream: blocks
touched by an agent commit in a recent, configurable window glow with a distinct marker (reuse the exact highlight
mechanism `setHighlight`/`HighlightBar` already use for "Show path" and X8's replay — no new renderer), coloured by
their current security verdict (clean / under review / at-risk), fading out as the window passes. This is the
single most demonstrable piece of the whole platform: a live system map that visibly reacts to what an AI agent is
doing to the codebase, in the same view an exec or security lead already uses to ask "are we resilient" (X10's own
usability finding named exactly this gap).
Acceptance: pushing a fixture agent commit lights up the right blocks on the map within the same bounded time Y3's
feed updates; the glow fades on schedule without a page reload; reduced-motion users get the same information
without the animation (a static distinct marker, not just a dimmer glow), consistent with every other motion-bearing
view in this app.
```

## Z5: A direct webhook for agent platforms that do not go through GitHub (optional)

Shipped: `src/lib/security/agentToken.ts` (`AgentToken`, `matchAgentToken`, `newAgentTokenId`), reusing `share/token.ts`'s
`newSecret`/`hashSecret`/`SECRET` format rather than inventing a second bearer-secret scheme - but a distinct stored
type from a read-only share, so revoking one can never touch the other (`Persist.listAgentTokens`/`addAgentToken`/
`revokeAgentToken`, all three adapters). `/api/agent-tokens` (GET/POST/DELETE, push access, same shape as `/api/shares`)
issues and revokes tokens; the `AgentTokenPanel` on the Triage page is where a maintainer does this. `/api/webhooks/agent`
is the endpoint itself: `repo` on the query string, the token checked (same order as X9's `ci-plan`: auth before the
body is even parsed) before `sha`/`agent`/`files` are validated, then the exact same `runIncrementalScan()` Y1's
GitHub webhook uses, persisted like a push (there is no speculative "PR" concept here - the change already happened
for real). `TriageEvent` gained an optional `source: "agent-webhook"` so the live feed can label where an entry came
from without disturbing `kind`'s existing push/pull_request semantics or Z1's gate logic, neither of which apply to
a direct report that by definition cannot open a PR.

```
For an agent tool or local workflow that never opens a GitHub PR (a local agent run, a non-GitHub-integrated
platform), a narrow, authenticated webhook a maintainer's own tooling can POST a diff to directly: "this ran against
repo X, here is what changed." Same incremental pipeline as Y1 downstream of it; same auth rigour as everything else
that can trigger a scan (a maintainer-issued, revocable token, not an open endpoint). Lower priority than Z0-Z4:
build only once a specific agent platform's lack of GitHub integration is actually blocking a customer.
Acceptance: a valid token triggers exactly the same incremental pipeline Y1's webhook does; a revoked or missing
token is refused with the same no-probing discipline (wrong, missing and revoked all answer alike) every other
secret-bearing endpoint in this app already has; the token is never logged or echoed back.
```
