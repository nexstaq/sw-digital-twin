# Prompt 1: Architecture view (one repo)

```
GOAL
Replace the generic detector-grouped block map with an architecture diagram: components placed by role in layers
(Clients / Edge -> API & Services -> Workers & Schedulers -> Data -> External), with trust boundaries, and every
interaction labelled with its protocol and the evidence for it. Ship it as a new "Architecture" lens, the default
view of a scan.

CONTEXT
- Repo: sw-digital-twin (Next.js 16, TypeScript, zod, ELK layout, @xyflow/react). Read AGENTS.md first.
- Today: src/lib/ingest/builder.ts builds nodes grouped into 4 fixed clusters (CI/CD, Infrastructure, Data &
  messaging, External) plus packages/services; max depth 2; edges merged at top-level siblings by
  src/lib/graph/rollup.ts. src/lib/graph/schemas.ts has 9 NodeKinds and 6 EdgeKinds (calls, triggers, deploys_to,
  depends_on, publishes, reads). Detectors: src/lib/ingest/detectors/{packages,actions,infra,code}.ts.
  Lenses: src/lib/graph/lens.ts. Rendering: src/components/twin/Canvas.tsx.
- Hard rules: every node and edge cites evidence (path:lines) or is flagged `inferred` with a confidence and a
  one-line reason; never invent a component; the verdict, security score and share/alert output must not change
  for non-architecture reasons; old stored graphs must still render.
- Rules first, AI optional: classification must work with the AI provider off. When the AI keys are configured
  (the same switch the plain-English descriptions use) the AI turns on by itself and may refine only what the rules
  left undecided; its output is `inferred`, carries a reason, and is checked against the evidence like anything else.

ACTIONS
1. Add to nodes: `role` (client, edge, api, service, worker, scheduler, datastore, queue, cache, external,
   identity, observability, pipeline), `layer`, `boundary` (public | internal | third-party), plus `inferred`
   and `confidence`. Default old graphs to a role derived from `kind`.
2. Write deterministic classification rules from signals: framework dependencies (next, express, fastapi,
   nestjs...), route and page files, cron/worker entry points, Dockerfile/compose/k8s/terraform, DB and queue
   clients, auth providers. Document the rule table in docs/ARCHITECTURE.md.
3. Add edge kinds: http, rpc, event, writes, auth. Add detectors for: outbound HTTP calls to env-configured URLs
   or hostnames (link to an internal component if a route matches, else to an external by hostname); DB access
   split into reads vs writes; queue producers and consumers by topic name; inbound and outbound webhooks;
   identity providers.
4. Remove the depth cap for architecture mode (cap by count per layer, with "+N more" grouping instead), and stop
   merging edges away: keep the real endpoints, aggregate only for display when zoomed out.
5. Layout: layered ELK left-to-right, one lane per layer, trust-boundary boxes, edge labels (protocol), legend.
6. New lens "Architecture": filter by layer/role, click an edge for its evidence, an "inferred" chip with the reason.
7. Optional AI refinement for nodes the rules left as "unclassified", active only when the AI keys are present.
8. Tests: unit tests per rule and detector; golden fixtures for three repo shapes (Next.js monolith, API plus
   worker plus queue, monorepo with two apps); one e2e that opens the lens and checks layers and an evidence card.
9. Update docs and keep tsc, eslint, vitest and the full Playwright suite green.

OUTPUT
- A PR with the changes, one commit per numbered step.
- docs/ARCHITECTURE.md: the role/rule table and what is detectable versus not.
- Screenshots of the lens on this repo and on two fixtures.
- A short list of interactions it could NOT detect, so the gaps are honest.
Acceptance: this repo renders with its Next.js app in the API layer, its data and external dependencies in the
right layers, and at least the routes-to-datastore and app-to-external edges labelled with evidence.
```
