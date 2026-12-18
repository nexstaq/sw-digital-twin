# Prompt 3: Combined view for multiple applications

```
GOAL
Model a business system made of several applications across several repos: a Landscape view (apps and the
interactions between them), drill-down into one app's architecture, and a Process view that maps business steps
onto components across apps and shows live operating metrics per step (active users, throughput, errors, latency).

CONTEXT
- Today everything is keyed by one repo: the scan (/scan?repo=), persistence, agent tokens, the live agent log,
  connectors, authorisation (authorizeRepo) and node ids (not namespaced). Read src/lib/persist/types.ts,
  src/lib/auth/viewer.ts, src/lib/ingest/pipeline.ts, src/lib/security/edges.ts (per-link risk scoring),
  src/lib/live/*, src/lib/connectors/*.
- Depends on Prompts 1 and 2. Pilot with two real apps: sw-digital-twin and vaanam-web (a pnpm monorepo, Next 15,
  apps/web plus apps/mobile, packages core/db/shared/ui).
- Rules: every cross-app link carries evidence and a confidence, or is explicitly "declared by a person";
  no repo data leaks across workspaces; a viewer sees only the repos they have access to.
- Declarations live in a file first: `.twin/workspace.yml` (apps, repos) and `.twin/process-*.yml`.

ACTIONS
1. Data model: Workspace { id, name, apps[] }, App { id, name, owner, criticality, repos[], environments[] },
   Process { id, name, steps[{ name, owner, nodeRefs: "repo::nodeId"[], slo? }] }. Namespace node ids as
   repo::id. Add persistence methods to all three adapters, a contract test, and CRUD APIs with authorisation
   (a user needs push access to every repo in an app to edit it; org admins manage workspaces).
2. Cross-repo link detection, each with evidence and confidence: (a) an HTTP base URL or hostname in one repo
   matching another app's domain or routes; (b) a package published by one repo and consumed by another;
   (c) shared datastore, queue or topic identity (hashed connection details, topic names); (d) event or API
   contracts; (e) CI links (repository_dispatch, workflow_call, `uses:` another repo); (f) runtime: calls between
   service.names in traces. Put new links in a review queue: confirm, reject or edit, and remember the decision.
3. Landscape view: apps as boxes with their repos and environment, cross-app edges labelled with protocol and
   rated for risk using the existing edge scorer; drill: Landscape -> app architecture (Prompt 1) -> component ->
   code. Breadcrumbs, and a legend that says which links are confirmed, inferred or declared.
4. Process view: a left-to-right step chain; each step shows its components (from any repo), owner, and live
   metrics; the step verdict is the worst of its components; show the blast radius across apps when a step is red.
5. Metrics: add an OTLP metrics endpoint (JSON gauges and sums on an allowlist, for example active_users,
   requests, errors, latency) stored as 5-minute buckets per service; "active users" is a plain count with no
   identifiers. Add an Operations panel (users active now, throughput, error rate, p95, trend) per app and per
   process step.
6. Live building across repos: one timeline per workspace showing agents working in any of its repos
   (reuse the live log keyed by repo, merged by workspace) with the existing flow, work-map and replay views.
7. Scale and safety: scans of N repos cached per commit and incremental; cap N; show partial results with
   per-repo status; no cross-workspace reads; audit who confirmed which link.
8. Tests: the namespacing, the link detectors with fixtures for both pilot repos, authorisation, the review
   queue, the Landscape and Process e2e; keep everything green. Deliver in four reviewable PRs: model and storage,
   detection and review queue, Landscape, Process and metrics.

OUTPUT
- Four PRs, each independently deployable and behind a workspace feature flag.
- docs/WORKSPACES.md: the model, how links are detected and reviewed, permissions, limits.
- A pilot configuration for sw-digital-twin plus vaanam-web, with the confirmed links and one declared process.
- A list of decisions it needed from the owner (for example which links to trust automatically).
Acceptance: the pilot workspace shows both apps, at least one evidenced cross-app link, one declared process
with live per-step metrics, and a viewer without access to one repo sees the workspace without that repo's data.
```
