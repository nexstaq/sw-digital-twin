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

## The AI option
Rules always run first and never need AI. When the AI settings and keys are present (`AI_GATEWAY_API_KEY`, or `GOOGLE_GENERATIVE_AI_API_KEY` for public repos only, the same switch the plain-English descriptions use), the AI turns on by itself and places only the blocks the rules left **unclassified** (at most 25 per scan, `src/lib/architecture/refine.ts`).
- It is sent names, kinds, parents and file paths. No source, no README, no summaries.
- Its answer is checked: an id it was not asked about, a role that is not in the list, "unclassified", or a block the rules already placed is ignored.
- What it places is marked **inferred**, and the block's drawer says "AI: <its reason>".
- A private repo never uses the free dev key. With no key, or on any failure, the blocks stay unclassified and the scan carries on (a failure adds a warning).

## Interactions
`src/lib/ingest/detectors/interactions.ts` reads source files (not tests, docs or build output) and makes typed links. Each cites up to 3 `file:line` places and carries a short label; click a link in the Architecture lens to see them under "How we know".

| Link | Found from | Clear or inferred |
|---|---|---|
| `http` to a host | an HTTP call (fetch, axios, got, requests, httpx …) with a URL literal on the same line | clear |
| `http` to a host | a base URL held in a constant, in a file that makes HTTP calls elsewhere | inferred |
| `http` to a configured address | an env var named *_URL, *_URI, *_HOST, *_ENDPOINT on an HTTP call line | inferred (the target is not in the repo) |
| `writes` to a data store | SQL (INSERT, UPDATE, DELETE, CREATE …) in a file that imports the store | clear |
| `writes` to a data store | a method named insert/create/update/save/put … in a file that imports the store | inferred |
| `event` from the code to a queue | send/publish/add/produce in a file that imports a queue client | inferred; the topic is in the label when it is a literal |
| `event` from a queue to the code | a Worker, subscribe, consume or task decorator | clear; topic in the label when literal |
| `event` from "Webhook senders" | a route file or route path containing "webhook" | clear |
| `auth` to a sign-in provider | importing Clerk, Auth.js, Auth0, Firebase, Supabase, Okta, Cognito, Keycloak | clear |

A link merged from several interactions is "inferred" only while every one of them is a guess.
Ignored: localhost, example.com, schema hosts, URLs in comments or prose, and files under tests, docs, dist, build, .next*.

## What this does not do yet
- It cannot see where an env-configured address points, calls built from several strings, or service-to-service calls inside one framework (RPC, GraphQL, server actions).
- In the Architecture lens the top level shows each data store, queue and external service as its own block, and links go to them. The stored map still merges links to the group boxes (every other lens and the verdict use that), and keeps each link's exact parts (`parts`) for this lens. A scan stored before `parts` existed keeps the group boxes until it is scanned again.
- A link's risk score is for the whole merged link; clicking one exact link shows that link's own evidence but the merged rating.
- No trust-boundary boxes or lane headers on the canvas; the boundary shows in each tile's subtitle.
- Stored scans from before this change get roles and interactions the next time they are scanned.
- Roles and interactions never change a verdict, a score, a share or an alert.
