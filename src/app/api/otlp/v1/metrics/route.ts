import { bucketsFromMetrics, MetricsBody } from "@/lib/connectors/otlp-metrics";
import { otlpAuthorized, otlpConfigured } from "@/lib/connectors/otlp-config";
import { poke } from "@/lib/github/bus";
import { persist } from "@/lib/persist";
import { LIMITS, rateLimit, tooMany } from "@/lib/security/ratelimit";

export const maxDuration = 30;
const MAX_BYTES = 1_000_000;

/**
 * OTLP/HTTP JSON metrics receiver, for an allowlist of metric names (today: active_users). Same key and repo header as traces:
 *   OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=https://HOST/api/otlp/v1/metrics
 *   OTEL_EXPORTER_OTLP_HEADERS=authorization=Bearer <OTLP_INGEST_KEY>,x-twin-repo=owner/name
 * Only the metric's value is kept, as a 5-minute peak per service. Attributes are never read.
 */
export async function POST(req: Request) {
  const rl = rateLimit(req, LIMITS.otlp);
  if (!rl.ok) return tooMany(rl);
  if (!otlpConfigured()) return Response.json({ error: "Ingest is not configured (set OTLP_INGEST_KEY)." }, { status: 503 });
  if (!otlpAuthorized(req.headers.get("authorization"))) return Response.json({ error: "Unauthorized." }, { status: 401 });

  const repo = (req.headers.get("x-twin-repo") ?? "").toLowerCase();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.includes("..")) return Response.json({ error: "Send the repository in an x-twin-repo header (owner/name)." }, { status: 400 });
  if (!(req.headers.get("content-type") ?? "").includes("json")) return Response.json({ error: "Only OTLP/HTTP JSON is supported." }, { status: 415 });

  const raw = await req.text();
  if (raw.length > MAX_BYTES) return Response.json({ error: "Batch too large." }, { status: 413 });
  let parsed;
  try { parsed = MetricsBody.safeParse(JSON.parse(raw)); } catch { parsed = null; }
  if (!parsed?.success) return Response.json({ error: "Not a valid OTLP metrics payload." }, { status: 400 });

  const buckets = bucketsFromMetrics(parsed.data);
  if (buckets.length) { await persist().putBuckets(repo, buckets); poke(repo); }
  return Response.json({ partialSuccess: {} });
}
