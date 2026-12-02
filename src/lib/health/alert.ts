import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Status } from "@/lib/graph/types";
import { parseDomain } from "@/lib/security/passive/domain";
import type { RuntimeVerdict } from "./runtime";

/**
 * T2 (docs/PROMPTS-TELEMETRY.md): an outbound alert on a verdict TRANSITION, never on every unchanged poll of an
 * ongoing incident. Unlike every bearer token already in this app (a share link, an agent-webhook token), this
 * secret is never hashed-only: the app itself must read it back to SIGN every outgoing alert, the same way a
 * maintainer's own receiver (Slack, a generic webhook) would need it to verify one. It is still never logged, and
 * a GET of this config never returns it again after creation - only the app keeps using it.
 */
export interface AlertWebhook {
  url: string;
  secret: string;
  createdBy: string;
  createdAt: number;
  /** the last ALERTED state per `${source}:${key}` series, so a repeat check of unchanged history never re-alerts */
  lastStates: Record<string, Status>;
}

/** https, no embedded credentials, not a raw IP (same spirit as the CI staging-origin check); unlike that one, a
 * path/query IS allowed, since real webhook URLs (Slack's incoming webhooks, most generic receivers) embed a token there. */
export const alertWebhookUrl = z.string().max(2000).transform((s, ctx) => {
  const bad = (message: string) => { ctx.addIssue({ code: "custom", message }); return z.NEVER; };
  let u: URL;
  try { u = new URL(s); } catch { return bad("must be a valid https URL"); }
  if (u.protocol !== "https:") return bad("must be https");
  if (u.username || u.password) return bad("must not contain credentials");
  const p = parseDomain(u.hostname); // also refuses a raw IP address and reserved/internal names
  return p.ok ? u.toString() : bad(p.reason);
});

export const newAlertSecret = () => randomBytes(32).toString("base64url");

/** `sha256=<hex hmac>` of the raw JSON body - the exact scheme this app already verifies GitHub's own webhooks with, so any receiver already built for that convention needs no new code to check this one. */
export const signAlertPayload = (secret: string, rawBody: string) => `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;

export interface AlertEvent {
  repo: string;
  /** "otlp:checkout-api" - the series this alert is about */
  key: string;
  state: Status;
  previousState: Status;
  reasons: string[];
  ts: number;
}

/**
 * Pure: compares the just-computed state of every series against the last state this repo was ALERTED about (not
 * the last state it merely had - those are the same only once an alert has actually been sent for a change).
 * "unknown" (no recent data) never alerts either way: a data gap is not itself a deviation. The very first reading
 * of a series alerts only if it starts out already degraded/failing - a baseline that happens to be clean is not
 * news, but one that is already broken the moment monitoring starts IS.
 */
export function detectTransitions(repo: string, current: Record<string, RuntimeVerdict | null>, lastStates: Record<string, Status>, now = Date.now()): { events: AlertEvent[]; nextStates: Record<string, Status> } {
  const events: AlertEvent[] = [];
  const nextStates: Record<string, Status> = { ...lastStates };
  for (const [key, verdict] of Object.entries(current)) {
    const state: Status = verdict?.state ?? "unknown";
    const previousState: Status = lastStates[key] ?? "unknown";
    if (state === "unknown") continue; // a data gap, never a deviation
    nextStates[key] = state;
    if (state === previousState) continue;
    if (previousState === "unknown" && state === "nominal") continue; // a first clean reading is not news
    events.push({ repo, key, state, previousState, reasons: verdict?.reasons ?? [], ts: now });
  }
  return { events, nextStates };
}

export function buildAlertPayload(e: AlertEvent, appOrigin: string, o: { scheduleAutoPaused?: boolean } = {}): object {
  const [source, label] = e.key.split(/:(.+)/).filter(Boolean);
  return {
    repo: e.repo, source, label: label ?? e.key, state: e.state, previousState: e.previousState,
    reasons: e.reasons, ts: e.ts, url: `${appOrigin}/health?repo=${encodeURIComponent(e.repo)}`,
    // T3: so the alert explaining a sustained failure never arrives separately from (or after) the action it triggered
    ...(o.scheduleAutoPaused ? { scheduleAutoPaused: true } : {}),
  };
}
