# Closing the loop on real telemetry: detection, alerting, guardrails (T0 to T3)

Fourth prompt set, continuing after `docs/PROMPTS.md` (P0-P7), the security work (S1-S4), the simulation agents
(H0, X0-X10), and the Triage/live-agent platform (Y0-Y3, Z0-Z5). Read `docs/HEALTH.md` first.

## Why this set exists

Before writing any of this, the three questions behind it turned out to already be mostly answered by existing
code, not new ground:
- **Telemetry ingestion is real**, not a fixture: OTLP traces, Sentry and Vercel connectors already feed a common
  `RuntimeBucket` rollup (`src/lib/health/signals.ts`), persisted with 7-day retention.
- **"Expected vs actual" already exists and is quantified**: `runtimeHealth()` (`src/lib/health/runtime.ts`) runs an
  EWMA + z-score baseline per service (`ewmaAnomaly()`, `src/lib/health/anomaly.ts`) and reports things like "error
  rate 12% (normally 0.4%)". This is live today, not a simulation.
- **Replay already exists end-to-end over real data**: `signalsAt()` (`src/lib/health/at.ts`) purely reconstructs
  the signal set as of any past instant from whatever `RuntimeBucket[]` is stored — real OTLP/Sentry/Vercel history
  or fixture, the function cannot tell the difference. `sampleFrames()`/`findIncident()`/`ReplayBar` already turn
  that into a scrubbable incident timeline on the map.

What is genuinely missing, confirmed by reading `src/lib/sim/blue/detect.ts`, `docs/BACKLOG.md` and every alerting/
guardrail code path in the app:
1. **B38**: a candidate request-volume anomaly rule exists only inside the *simulation's* detection-gap check
   (`checkReadAmplification`); the real production `runtimeHealth()` has no signal for request volume at all, only
   error rate and latency. A real flood of successful, error-free reads (read amplification, scraping) is invisible
   to live health today, however large it gets.
2. **Alerting does not exist anywhere in this app.** Every "verdict" is pull-only (a page you load, a feed you poll).
3. **A guardrail does not exist anywhere in this app.** Nothing automated ever happens in response to a health
   verdict; a maintainer must notice and act by hand, including re-scanning a repo whose own staging site is
   currently on fire.

Decided with the user before this set was written: alerting is a maintainer-configured outbound webhook (not email,
not in-app only); the guardrail auto-pauses a repo's scheduled re-scan (`Schedule`, already exists) rather than
acting on live production traffic, which this app has no path to and should not pretend to; "expected behaviour"
stays the existing self-relative EWMA baseline — no new maintainer-set static thresholds, no new config surface to
misconfigure or forget.

## Sequencing

```
T0 (close B38: real request-volume detection) ─────────────┐
                                                             ├─→ T2 (alert webhook) → T3 (guardrail: auto-pause)
T1 (confirm/extend replay over real sources) ───────────────┘
```

T0 and T1 can run in parallel; both are prerequisites for T2 (an alert needs a real detection to fire on, and needs
to be demonstrable against replayed history, not only live-tailed data). T3 depends on T2 (a guardrail that acts
silently, with no alert explaining why, is worse than no guardrail).

## T0: Wire the request-volume anomaly rule into the real health engine

Shipped: `runtimeHealth()` (`src/lib/health/runtime.ts`) gained the exact EWMA check `blue/detect.ts`'s
`checkReadAmplification` used to merely demonstrate as a candidate, judged entirely against its own baseline (never
escalating past `degraded` on volume alone — a traffic surge is not, by itself, proof of an incident the way an
elevated error rate is). `checkReadAmplification` collapsed to one path now that the real engine catches its own
scenario; its note and suggestion text were reworded to match, and the one acceptance test that documented the gap
now documents the fix, proven directly against the real engine, not just asserted. **Known, honest gap** (B53): the
detection-gap finding's synthetic, non-repo path (for a "missed" check with no backing scanner finding) had exactly
one exerciser — read-amplification — which no longer produces a "missed" row under the standard fixture flood, so
that branch is currently unexercised by any test, though untouched and still correct.

```
Add a request-volume EWMA check to `runtimeHealth()`, the same mechanism already used for error rate and latency
(self-relative baseline, no maintainer-set threshold): a bucket's `requests` count that is anomalously high against
its own learned baseline degrades the node's state, with a reason string ("340 requests/min, normally 40"). Never
escalates to `failing` on volume alone — a legitimate traffic surge is not proof of an incident, and this rule's own
false-positive risk (unlike error rate, "more traffic" is not inherently bad) is exactly why it was a candidate, not
shipped, until now.
Once real, `checkReadAmplification`'s (`src/lib/sim/blue/detect.ts`) candidate-only branch is dead code: the engine
now catches what the candidate used to merely predict. Collapse it to one path and update the note text and B38
accordingly; the detection-gap finding this check produces should only fire when the now-real engine still misses
something (there should be none left, for this exact weakness, but keep the gap-finding mechanism for whatever the
engine still cannot see).
Acceptance: a real flood of successful, error-free reads against a route (the exact scenario `checkReadAmplification`
already exercises) now shows `degraded` on that node from `runtimeHealth()` itself, with a reason naming the volume
and its baseline; an ordinary, gradually-growing traffic pattern never triggers it (the baseline adapts); nothing
escalates to `failing` from volume alone.
```

## T1: Confirm replay already covers every real telemetry source, end to end

Shipped as a test-and-document pass, exactly as this prompt allowed for: no production code changed.
`src/lib/health/replay-multisource.test.ts` reconstructs a real, mixed-vendor incident — a bad Vercel deploy
(`DeploySignal`, not a `RuntimeBucket` at all: a different signal kind entirely, handled by `envHealth()`, not
`runtimeHealth()`) that then shows up as Sentry error counts, then OTel error rate, as the failure spreads
downstream through three real nodes. One correction to this prompt's own premise, caught while writing the test:
Vercel's connector (`src/lib/connectors/vercel.ts`) never produces a `RuntimeBucket` — it reports deploy state only
— so "OTLP, Sentry and Vercel buckets" was not quite right; the real claim is that replay generalises over every
signal KIND this app ingests, runtime buckets or deploy events, not just over bucket *sources*. `signalsAt()`,
`sampleFrames()` and `findIncident()` reconstructed the correct patient-zero (the deploy), the correct propagation
order across all three sources, a correct mid-incident partial snapshot, and did so deterministically on a second
replay of the same window — confirming the claim rather than finding a gap to fix.

```
`signalsAt()`/`sampleFrames()`/`ReplayBar` were built to generalise over whatever `RuntimeBucket[]` is stored,
regardless of source. Write the test that was never written: ingest real-shaped OTLP, Sentry and Vercel buckets for
the same repo, confirm the replay timeline reconstructs them identically to a GitHub-run-derived bucket at the same
point in time, and that `ReplayBar` scrubbing through a window spanning all three sources never drops or
misattributes one. If a genuine gap is found (a source-specific field the replay path silently ignores), fix it;
if none is found, this prompt is a test-and-document pass, not a feature build, and should say so honestly rather
than inventing work.
Acceptance: one incident timeline, replayed from real multi-source telemetry recorded over several hours, shows the
correct node and the correct cause at every scrubbed point, with a dedicated e2e or integration test proving it
(not just inspection).
```

## T2: An alert webhook on a verdict transition

Shipped: `src/lib/health/alert.ts` (`AlertWebhook`, `alertWebhookUrl`, `signAlertPayload`, `detectTransitions`,
`buildAlertPayload`) and `src/lib/health/alertRun.ts` (`checkAndSendAlerts`, the one impure orchestration step).
`Persist.getAlertWebhook`/`putAlertWebhook` (all three adapters) store the config, including the per-series
last-alerted state so a repeat check is idempotent; `/api/alert-webhook` (GET/POST/DELETE, push access) lets a
maintainer configure it, and `AlertWebhookPanel` on the Triage page is where they do it. Wired into
`/api/otlp/v1/traces` (the only source this app actually persists as `RuntimeBucket` history today - see T1's own
correction about Sentry/Vercel): a failed delivery keeps the OLD recorded state rather than marking a transition as
"handled", so the exact same transition is detected and retried on the next batch rather than dropped silently.
**Known, deliberate scope boundary**: alerting only triggers from OTLP ingestion (push-based, genuinely real-time);
Sentry, Vercel and GitHub-run/deploy-driven health changes are not yet wired into a recurring check, because the
app's only other re-check path (the per-viewer live SSE stream) runs only while someone has the page open, and
Vercel's own Cron on the Hobby plan this app targets runs at most once a day (`docs/SECURITY-ANALYSIS.md`) — too
coarse for "near real-time" alerting. Extending alerting to those sources needs either persisting their buckets
(not done today - see `src/lib/connectors/collect.ts`) or hooking the SSE stream's own refresh loop, left as a
follow-up rather than forced into this prompt's scope.

```
A maintainer configures an outbound webhook URL (and gets a signing secret, HMAC-signed the same way this app
already verifies GitHub's own webhooks, so a receiver can verify authenticity) per repo. When a node's
`runtimeHealth()` state TRANSITIONS into `degraded` or `failing` (never on every unchanged poll of an ongoing
incident: track last-alerted state per node, alert again only on a further transition, e.g. degraded → failing, or
on recovery), POST a signed payload naming the repo, the node, the new state, the reasons, and a link back to the
app. Needs its own persisted config (`Persist.getAlertWebhook`/`putAlertWebhook`, following the exact shape of every
other per-repo secret this app already stores: only a hash or the config needed to verify, a secret shown once).
This is NOT the inbound `Connector` pattern (`src/lib/connectors/`) — those pull telemetry in; this pushes an alert
out — so it gets its own small module, not a forced fit into an interface built for the opposite direction.
Acceptance: a transition into `degraded` fires exactly one webhook, signed and verifiable; staying `degraded` on the
next check fires nothing more; a further transition to `failing` fires again; recovery to `nominal` fires once;
replaying the same history twice (T1) fires the same alerts once each, not twice — a re-check of already-seen
history is idempotent.
```

## T3: A guardrail that auto-pauses a repo's own scheduled re-scan

Shipped: `src/lib/health/guardrail.ts` (`pauseForGuardrail`, pure) and its wiring into `checkAndSendAlerts()` —
triggered by a transition into `failing` specifically (never `degraded`), since `runtimeHealth()`'s own "last two
consecutive buckets must agree" discipline already is the sustained-failure guarantee this prompt originally asked
for as a second layer; adding another consecutive-check counter on top would have been redundant. `Schedule` gained
`pausedBy`/`pausedAt` (`src/lib/security/types.ts`), `isDue()` skips a paused schedule, and `PUT /api/security/schedule`
clears the pause the moment a maintainer chooses ANY cadence again - their own explicit choice always wins over the
guardrail. The alert T2 already sends for the same "failing" transition is enriched with `scheduleAutoPaused: true`
in the same request, so the explanation arrives with the action, never separately. `ScheduledScans.tsx` shows
"Paused automatically" distinctly from the ordinary "enabled, has not run yet" state.

```
When a repo's health is `failing` on two consecutive scheduled checks (the same "last2.every" discipline
`runtimeHealth()` already uses internally, so one flaky sample cannot trip it), automatically disable that repo's
own `Schedule` (reuse the existing mechanism, not a new one) and send the T2 alert explaining why, with a plain way
for a maintainer to re-enable it from the settings UI where the schedule already lives. Record that THIS schedule
was auto-paused (not manually), distinctly, so the settings UI can say so rather than silently showing "off" with no
explanation of who or what turned it off.
Acceptance: a sustained `failing` state disables the schedule exactly once (never re-disables an already-disabled
one, never loops); the settings UI visibly distinguishes an auto-paused schedule from a manually-disabled one; a
maintainer can re-enable it in one action; the alert that explains the pause arrives before or with the pause
itself, never silently.
```

## Where this leaves things

T0-T3 are all shipped. The honest gaps that remain, for whoever picks this up next: B52 (no true crown-jewel-specific
trend, see Z2), B53 (the detection-gap finding's synthetic-path branch has no live exerciser now that B38 closed its
one example), and alerting/guardrail coverage stops at OTLP (push-based, genuinely real-time) - Sentry, Vercel and
GitHub-run/deploy-driven health changes still have no recurring check behind them, for the Vercel-Cron-cadence
reason explained in T2. Extending that needs either persisting Sentry/Vercel history as `RuntimeBucket`s (not done
today) or hooking the per-viewer SSE stream's own refresh loop - a deliberate choice to leave for a real need to
surface it, not a gap nobody noticed.
