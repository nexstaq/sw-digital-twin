import { persist } from "@/lib/persist";
import type { Persist } from "@/lib/persist/types";
import { buildAlertPayload, detectTransitions, signAlertPayload, type AlertEvent } from "./alert";
import { pauseForGuardrail } from "./guardrail";
import { runtimeHealth, WINDOW } from "./runtime";
import type { RuntimeBucket } from "./signals";

const TIMEOUT_MS = 5000;

async function sendAlert(e: AlertEvent, secret: string, url: string, appOrigin: string, f: typeof fetch, scheduleAutoPaused: boolean): Promise<void> {
  const body = JSON.stringify(buildAlertPayload(e, appOrigin, { scheduleAutoPaused }));
  const res = await f(url, {
    method: "POST", body, signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "content-type": "application/json", "x-twin-signature-256": signAlertPayload(secret, body) },
  });
  if (!res.ok) throw new Error(`Alert webhook responded ${res.status}`);
}

/**
 * T3: on a transition into "failing" (never "degraded" alone - more on this in guardrail.ts), auto-pause this
 * repo's own scheduled re-scan, so a system already on fire is not also repeatedly hammered by automated scanning.
 * Applied BEFORE the alert is sent, so the alert that explains the pause can actually say so.
 */
async function applyGuardrail(repo: string, events: AlertEvent[], store: Persist, now: number): Promise<boolean> {
  if (!events.some((e) => e.state === "failing")) return false;
  const schedule = await store.getSchedule(repo);
  if (!schedule || schedule.pausedBy) return false; // nothing to pause, or already paused
  await store.putSchedule(repo, pauseForGuardrail(schedule, now));
  return true;
}

/**
 * The one impure step: recomputes every runtime series' health for this repo, sends a signed alert for each real
 * transition (never for an unchanged poll), and persists the new last-alerted state - but ONLY for a series whose
 * send actually succeeded. A failed delivery (receiver down, timeout) keeps its OLD recorded state, so the exact
 * same transition is detected and retried the next time this runs, rather than being silently dropped forever.
 * Called from wherever fresh telemetry just landed (currently: the OTLP ingestion route, the only source this app
 * persists as RuntimeBucket history today - see docs/PROMPTS-TELEMETRY.md, T2).
 */
export async function checkAndSendAlerts(repo: string, appOrigin: string, o: { store?: Persist; fetch?: typeof fetch; now?: number } = {}): Promise<{ sent: number; failed: number }> {
  const store = o.store ?? persist();
  const webhook = await store.getAlertWebhook(repo);
  if (!webhook) return { sent: 0, failed: 0 };
  const now = o.now ?? Date.now();
  const f = o.fetch ?? fetch;

  // per-link rollups (otlp-edge) and metric peaks (otlp-metric) are not service health series: they never raise an alert
  const buckets = (await store.getBuckets(repo, now - WINDOW)).filter((b) => b.source !== "otlp-edge" && b.source !== "otlp-metric");
  const bySeries = new Map<string, RuntimeBucket[]>();
  for (const b of buckets) { const key = `${b.source}:${b.key}`; (bySeries.get(key) ?? bySeries.set(key, []).get(key)!).push(b); }
  const current: Record<string, ReturnType<typeof runtimeHealth>> = {};
  for (const [key, series] of bySeries) current[key] = runtimeHealth(series, now);

  const { events, nextStates } = detectTransitions(repo, current, webhook.lastStates, now);
  if (!events.length) return { sent: 0, failed: 0 };

  const paused = await applyGuardrail(repo, events, store, now);
  const results = await Promise.all(events.map(async (e) => {
    try { await sendAlert(e, webhook.secret, webhook.url, appOrigin, f, paused && e.state === "failing"); return { key: e.key, ok: true }; }
    catch { return { key: e.key, ok: false }; }
  }));

  const finalStates = { ...nextStates };
  for (const r of results.filter((x) => !x.ok)) {
    const prior = webhook.lastStates[r.key];
    if (prior === undefined) delete finalStates[r.key]; else finalStates[r.key] = prior;
  }
  await store.putAlertWebhook(repo, { ...webhook, lastStates: finalStates });
  return { sent: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
}
