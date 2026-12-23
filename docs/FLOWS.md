# Flows

A flow is a named path through the architecture: where work enters, then what it touches, in order. Pick one in the Architecture lens (bottom right) and its blocks are numbered, the rest fade, and each step shows the file that proves it.

## Two sources
**Found in the code** (`src/lib/flows/derive.ts`). An entry point plus the interactions found in the *same file*:
- a route (`POST /api/orders`) → its service → what that file writes to, reads, calls over HTTP, publishes, or signs in with;
- a webhook route → the service → what the webhook file does;
- a queue consumer → the service → what the consumer file does.

Links are attributed to a package, not to one handler. So an interaction in some other file is **not** claimed for the route when the route's own file shows it. When the route's own file shows nothing (most real handlers call into a library), the scan follows its local imports, **up to two hops** (relative paths and the `@/` alias only; never packages, never outside the repo), and uses what it finds there. Those steps are **medium** confidence and say which file they came from (`writes · via src/lib/billing.ts`), because an import is not proof the handler calls that code. A file that most routes reach (persistence, auth, a shared client) is ignored, since it would make every route look the same. A route that reaches nothing specific gets no flow: a flow you cannot trace to a file would be a guess dressed as a fact. At most 12 are kept, longest first.

On this repository (70 routes, all calling shared libraries) the same-file rule found none; with imports it finds three, each naming the library file.

**Declared** in `.twin/flows.yml` in the repo:

```yaml
flows:
  - name: A customer pays
    trigger: Browser          # optional, shown as the start
    steps: [acme-shop, Stripe]   # component names, as shown on the map
```

Names are matched ignoring case against a block's name, its plain-English name, or its id. A declared flow replaces a found one that starts at the same block. Problems are reported, never silently dropped:
- a name that matches nothing → listed as a scan warning, and the flow is hidden if fewer than two steps remain;
- two steps with no known link → kept, marked "declared, no link known" (low confidence);
- a route and the service that contains it need no link.

## What a step says
Each step has a label (writes, HTTP, sign-in, handled by …), the evidence rows, a confidence (high: in the entry point's own file or a known link; medium: found in a file the entry point imports; low: declared with no known link) and an "inferred" tag when the underlying link is a guess.

## Confirmed by telemetry (observed)
When OpenTelemetry traces reach `/api/otlp/v1/traces`, each step of a flow shows **seen** or **not seen** for the last 24 hours, and the flow says "3 of 4 steps seen" or "All 4 steps seen". With no telemetry at all it says so and shows nothing as seen or not seen: a repo that sends nothing proves nothing.

What is read from a span, and nothing else (`src/lib/connectors/otlp.ts`):

| Attribute | Becomes | Matches a step that is |
|---|---|---|
| `db.system` | a link to a data store | a data store or queue (postgresql, mysql, redis, mongodb …) |
| `peer.service` or `server.address` on a client span | a link to another service | an external service, by host or name |
| `http.route` (+ method) on a server span | a route that received traffic | a route; `/orders/[id]`, `/orders/:id` and `/orders/{id}` are the same |
| `service.name` | which service sent it | the service block, by name or by a confirmed mapping |

What is kept: per 5 minutes, per link, the request and error rate and the p95 latency (source `otlp-edge`, same table and 7-day retention as the existing rollups). What is never kept by default: the span, trace or span ids, SQL, URLs, query strings, headers, bodies, user ids, or any attribute not in the table. At most 200 distinct links per batch are accepted. These rollups never raise an alert and never change a verdict. The one exception, off unless the server sets `TWIN_TRACE_HOPS=1`, is described in docs/WORKSPACES.md ("Following a request").

### Try it on vaanam-web
1. Set a secret for ingest and redeploy (production returns 503 until `OTLP_INGEST_KEY` is set): `vercel env add OTLP_INGEST_KEY production`, then deploy.
2. In vaanam-web (`apps/web`, Next 15, which already has Sentry with tracing off), add `@vercel/otel` and, only when the endpoint variable is set, call `registerOTel({ serviceName: "vaanam-web" })` in `instrumentation.ts`. Test on a preview with `SENTRY_DSN` unset: two tracing setups in one process can conflict. The twin accepts JSON only, so check your `@vercel/otel` version can export `http/json`.
3. On that preview: `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=<twin>/api/otlp/v1/traces`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, `OTEL_EXPORTER_OTLP_HEADERS=authorization=Bearer <key>,x-twin-repo=nexstaq/vaanam-web`.
4. Use the app for a few minutes, scan `nexstaq/vaanam-web`, open Architecture, pick a flow. Steps turn "seen" after the next 5-minute bucket.
5. Database and outbound-call spans need the database and HTTP client instrumented (auto-instrumentation does this for pg, fetch and undici). If a step stays "not seen" while traffic flows, the span probably lacks `db.system` or `server.address`.

## Not built yet
- Active users and other operations metrics. This is traces only; an OTLP **metrics** endpoint and an Operations panel are backlog A8.
- Observed links that static analysis missed ("observed only") are not drawn on the map yet.
- A flow's steps are not checked in order, only each one for being seen.
- Flows across several repos (backlog A8). Branching flows (A5b).

## When no flow can be traced

The Architecture lens then shows a small **No flows traced** panel instead of the picker. It says why (nothing on the map showed what a route touches, and a guessed path would look like a fact), and offers a **draft `.twin/flows.yml` built from the map's own blocks**: up to three routes, each with the service that contains it and the first data store or outside service. Copy it, edit it, commit it, rescan. The draft names only blocks that exist and does not claim a route calls the data store; a step with no known link shows as "declared, no link known" until telemetry or code confirms it. A map scanned before flows existed shows the same panel: rescan it.
