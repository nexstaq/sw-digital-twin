# Operations: users, traffic, errors and speed

The **Operations** button (left panel, maintainers) shows, per service: **users active now**, requests per minute, error rate and p95 latency, with an hourly strip for users and for traffic over the last 24 hours. It refreshes every 10 seconds.

## What feeds it
| Number | Comes from | Endpoint |
|---|---|---|
| Users now / peak | an `active_users` gauge the app reports | `POST /api/otlp/v1/metrics` |
| Requests/min, error rate, p95 | server spans (`kind` = server) | `POST /api/otlp/v1/traces` |

Both take OTLP/HTTP **JSON** and the same headers: `authorization: Bearer <OTLP_INGEST_KEY>` and `x-twin-repo: owner/name`. Production returns 503 until `OTLP_INGEST_KEY` is set.

## What is kept, and what is not
- `active_users` is a plain count the app computes (for example, people with activity in the last 5 minutes). **No ids, no names, no labels.** The only metric accepted today is `active_users`; every other metric in a payload is dropped on arrival, and every data-point attribute is ignored.
- Per service and 5-minute window the twin keeps the **peak** of the gauge, not a sum, so reporting every 15 seconds, resending a batch, or running two instances cannot inflate it. If your app runs several instances that each count only their own users, send the total from one place instead: the twin takes the highest value, not the sum of instances.
- "Users now" is the newest reading from the last 15 minutes. With no recent reading it shows "–" and says so; it never shows 0 for silence.
- At most 100 distinct series per batch, values 0 to 1,000,000,000, nothing stamped more than 5 minutes in the future. These rollups never raise an alert.
- Storage: the peak is held in the existing rollup table (source `otlp-metric`, in the `p95Ms` column, which already merges by maximum). No database change.

## Send it from vaanam-web (Next.js)
1. Count active users in your own way, for example sessions seen in the last 5 minutes.
2. Register an observable gauge named exactly `active_users`:

```ts
import { metrics } from "@opentelemetry/api";

metrics.getMeter("vaanam").createObservableGauge("active_users").addCallback(async (result) => {
  result.observe(await countActiveSessions()); // a number: no attributes
});
```
3. Export metrics as OTLP **JSON** to the twin, every 15 to 60 seconds. With `@opentelemetry/sdk-metrics` and `@opentelemetry/exporter-metrics-otlp-http` (its default encoding is JSON; confirm in your installed version):
   - `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=https://<twin>/api/otlp/v1/metrics`
   - `OTEL_EXPORTER_OTLP_HEADERS=authorization=Bearer <key>,x-twin-repo=nexstaq/vaanam-web`
   - `service.name` = `vaanam-web` (the name that appears on the card).
4. Traces for traffic, errors and speed: see docs/FLOWS.md ("Try it on vaanam-web").
5. Open the repo in the twin, press **Operations**.

vaanam-web has Sentry with tracing off; test on a preview with `SENTRY_DSN` unset, because two tracing setups in one process can conflict.

## Per application
A workspace groups services by application and shows them on one page: see docs/WORKSPACES.md ("the workspace page"). Set `TWIN_WORKSPACES=1` to turn workspaces on.

## Not built yet
- Grouping by **process step** (needs the Process view, A8e). The single-repo panel lists services as the telemetry names them.
- Other metrics (queue depth, signups, revenue), and thresholds or alerts on them.
- An active-users count derived from traces: it has to be reported, it cannot be inferred.
