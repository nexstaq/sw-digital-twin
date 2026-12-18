# Prompt 2: Flows (request, data and process paths)

```
GOAL
Show how work flows through the architecture: named flows (for example "a user signs in", "an order is placed")
drawn as ordered, numbered paths on the map, each step traced to evidence, and confirmed or contradicted by real
runtime telemetry when OpenTelemetry is connected.

CONTEXT
- Depends on the architecture layer (typed edges, roles). Read src/lib/graph/{schemas,lens,rollup}.ts and the
  "Flow" lens, which today means the delivery pipeline only.
- Telemetry: src/app/api/otlp/v1/traces/route.ts and src/lib/connectors/otlp.ts reduce spans to 5-minute rollups
  per service.name (requests, errors, p95) and discard the spans. Parent/child span structure, peer.service,
  db.system and http.route are discarded. Persistence: src/lib/persist (memory, file, Postgres adapters) with a
  shared contract test. Live health: src/lib/health/*.
- Privacy: never store span attributes beyond an allowlist; never user ids, headers or bodies.
- Declarations live in a file first: `.twin/flows.yml` in the repo.

ACTIONS
1. Flow model: Flow { id, name, trigger, steps[{ nodeId, edgeId?, kind, evidence, confidence }], source: static |
   declared | observed }. Validate with zod; store per repo.
2. Static derivation: start from entry points (page, endpoint, webhook, cron, queue consumer) and walk typed
   edges (http, event, read, write) with depth and branching caps; name flows from the entry point; rank by
   criticality; mark every step's confidence.
3. Declared flows: a `.twin/flows.yml` in the repo (name, trigger, steps by component name). Validate against the
   graph, report unknown names as errors in the UI, and let declared flows override inferred ones.
4. Observed flows: extend the OTLP ingest to keep EDGE aggregates per 5-minute bucket (caller service ->
   callee service, db.system, http.route, count, errors, p95) from allowlisted attributes only, still discarding
   spans. Add it to the persistence contract for all three adapters, with a contract test.
5. Reconcile: tag each static edge "observed" or "never seen in N days"; add edges that telemetry shows but the
   static analysis missed, as "observed only".
6. UI: a Flow lens with a flow picker; selecting one highlights its path with step numbers and an animated
   direction; per-step live metrics from the observed data; a banner for "step X not observed"; works in replay.
7. API plus tests: unit tests for the walk, the yml validation and the reconciliation; an e2e that posts OTLP
   JSON for two services and checks an observed edge and a flow step turning from "never seen" to "observed".
8. Docs, and everything green.

OUTPUT
- PR with the model, derivation, ingest change, lens and tests.
- docs/FLOWS.md: how flows are derived, the declared-flow file format with an example, the telemetry attributes
  kept, and what is never stored.
- A demo script: post sample traces, show the flow lighting up.
Acceptance: for this repo or a fixture, at least one named flow of 4+ steps appears with evidence on every step,
and observed telemetry changes the state of its steps without any span being stored.
```
