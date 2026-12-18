# Architecture view

The **Architecture** lens places every component by what it *is* (its role) in a left-to-right set of layers, instead of by which detector found it.

Layers, in order: Clients, Edge, APIs & services, Workers & schedulers, Data, External services, Delivery & infrastructure.

## How a role is chosen
Deterministic rules, first match wins (`src/lib/architecture/classify.ts`). No AI is needed.

| Signal | Role | Layer | Boundary | Inferred? |
|---|---|---|---|---|
| CI workflow (`wf:`, kind `job`) | pipeline | Delivery | internal | no |
| Infrastructure definition (kind `env`) | infra | Delivery | internal | no |
| Database / storage client | datastore | Data | internal | no |
| Redis, memcache, Upstash, Valkey | cache | Data | internal | no |
| Queue client (Kafka, SQS, BullMQ …) | queue | Data | internal | no |
| Clerk, Auth.js, Auth0, Firebase, Supabase, Okta, Cognito | identity | External | third-party | no |
| Sentry, Datadog, PostHog, OpenTelemetry, Analytics | observability | External | third-party | no |
| Any other third-party SDK | external | External | third-party | no |
| Route that receives requests (GET/POST/API …) | api | Services | public | no |
| `PAGE` route | client | Clients | public | no |
| Entry-point file | service | Services | internal | no |
| Name or path says cron / schedule | scheduler | Workers | internal | **yes** |
| Name or path says worker / consumer / job / queue | worker | Workers | internal | **yes** |
| Name says Vercel project / container image / docker / k8s / terraform … | infra | Delivery | internal | **yes** |
| Name says gateway / proxy / nginx / ingress | edge | Edge | public | **yes** |
| Name says mobile / expo / ios / android / ui / frontend | client | Clients | public | **yes** |
| A service from a manifest | service | Services | internal | no |
| Nothing says | unclassified | Services | internal | **yes** |

A child with no signal of its own takes its parent's lane and is marked inferred ("Inside web: …").
Anything marked **inferred** shows "· inferred" under its name, and its reason is stored in `roleReason`.

## What this step does not do yet
- No new interactions. Edges are still the six detector kinds merged to siblings. The schema already accepts `http`, `rpc`, `event`, `writes` and `auth` so detectors can add them next.
- No trust-boundary boxes or lane headers on the canvas; the boundary shows in each tile's subtitle.
- Stored scans from before this change get roles the next time they are scanned.
- The optional AI refinement of "unclassified" nodes is not built yet.
- Roles never change a verdict, a score, a share or an alert.
