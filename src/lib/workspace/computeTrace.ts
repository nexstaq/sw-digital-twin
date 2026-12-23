import { persist } from "@/lib/persist";
import { pathMatches } from "@/lib/shapes/pair";
import { HOP_TTL_MS, isTraceId, type Hop } from "@/lib/trace/types";
import type { WorkspaceView } from "./assemble";
import type { ProcessViewData, StepView } from "./computeProcess";

/**
 * Follows one request (a trace id) across the repositories of a workspace, against one process: which steps it reached, in what order and
 * how long after the start, and where it stopped. Only hops stored for repositories THIS viewer can read are used; a trace that goes on in
 * a repository they cannot read simply looks shorter, and the result says part of it may be hidden. Hops are ids, timings and a name from an
 * allowlist (see src/lib/trace/types.ts); nothing from a request's content is ever held.
 */
export interface TraceSpanView { repo: string; service: string; kind: Hop["kind"]; op: string; offsetMs: number; durMs: number; error: boolean; depth: number; step?: string }
export interface TraceStepView { id: string; status: "reached" | "failed" | "not-reached" | "unchecked"; firstOffsetMs?: number; spans: number; note?: string }
export interface TraceHandoffView { from: string; to: string; kind: string; status: "followed" | "stopped" | "not-reached" | "unchecked"; afterMs?: number; advice?: string }
export interface TraceResult {
  trace: string;
  found: boolean;
  startedAt?: number;
  totalMs?: number;
  spans: TraceSpanView[];
  steps: TraceStepView[];
  handoffs: TraceHandoffView[];
  /** one sentence: where the request stopped, or that it reached every step */
  summary: string;
  /** part of the request may have gone on in a repository the viewer cannot read */
  maybeHidden: boolean;
  notes: string[];
}
export interface RecentTrace { trace: string; startedAt: number; spans: number; repos: number; error: boolean }

const MAX_SPANS = 300;

const routeShape = (op: string) => op.replace(/\[\[?\.{0,3}([^\]]+)\]\]?/g, "{$1}").replace(/:([A-Za-z_]\w*)/g, "{$1}");

/** does this hop belong to this step? A step names a route or queue in its repository, or just a repository. */
export function hopMatchesStep(step: StepView, repo: string, h: Hop, role?: "send" | "receive"): boolean {
  if (!step.repo || step.repo !== repo) return false;
  const spec = step.block?.trim();
  if (!spec) return true;
  const http = /^([A-Za-z]+)\s+(\/\S*)$/.exec(spec);
  if (http) {
    if (h.kind !== "server") return false;
    const m = /^([A-Z]+) (\/\S*)$/.exec(routeShape(h.op));
    return !!m && m[1] === http[1].toUpperCase() && pathMatches(m[2], http[2]);
  }
  if (/^queue:/.test(spec)) return h.op === spec && (role === "send" ? h.kind === "producer" : role === "receive" ? h.kind === "consumer" : h.kind === "producer" || h.kind === "consumer");
  return false;
}
const checkable = (s: StepView) => !!s.repo && s.status !== "restricted" && s.status !== "outside" && s.status !== "manual" && (!s.block || /^([A-Za-z]+\s+\/|queue:)/.test(s.block));

async function readable(view: WorkspaceView, now: number): Promise<{ repo: string; hops: Hop[] }[]> {
  const repos = [...new Set(view.apps.flatMap((a) => a.repos).filter((r) => r.status === "ok").map((r) => r.repo))];
  return Promise.all(repos.map(async (repo) => ({ repo, hops: await persist().getHops(repo, now - HOP_TTL_MS).catch(() => []) })));
}

export async function recentTraces(view: WorkspaceView, now = Date.now()): Promise<RecentTrace[]> {
  const by = new Map<string, { startedAt: number; spans: number; repos: Set<string>; error: boolean }>();
  for (const { repo, hops } of await readable(view, now)) for (const h of hops) {
    const t = by.get(h.trace) ?? by.set(h.trace, { startedAt: h.start, spans: 0, repos: new Set(), error: false }).get(h.trace)!;
    t.startedAt = Math.min(t.startedAt, h.start); t.spans++; t.repos.add(repo); t.error ||= h.error;
  }
  return [...by.entries()].map(([trace, t]) => ({ trace, startedAt: t.startedAt, spans: t.spans, repos: t.repos.size, error: t.error })).sort((a, b) => b.startedAt - a.startedAt).slice(0, 15);
}

const ADVICE: Record<string, string> = {
  http: "The caller's span was seen, but the callee reported nothing under the same trace. Common causes: the call does not forward the traceparent header (OpenTelemetry's fetch instrumentation does this), or the callee does not export traces to this twin.",
  queue: "The producer's span was seen, but nothing for this trace reached the consumer. Common causes: the message does not carry a traceparent header (with Vercel Queues, pass it in the headers option of send() and continue the trace in the handler), or the consumer does not export traces to this twin.",
  event: "The emitting span was seen, but nothing for this trace reached the listener. Common causes: the trace context is not carried with the event, or the listener does not export traces to this twin.",
};

export async function followTrace(view: WorkspaceView, process: ProcessViewData | null, traceId: string, now = Date.now()): Promise<TraceResult> {
  const trace = traceId.toLowerCase();
  const empty = (summary: string): TraceResult => ({ trace, found: false, spans: [], steps: [], handoffs: [], summary, maybeHidden: false, notes: [] });
  if (!isTraceId(trace)) return empty("That is not a trace id. It is 32 letters and digits (0-9, a-f).");

  const mine: { repo: string; h: Hop }[] = [];
  for (const { repo, hops } of await readable(view, now)) for (const h of hops) if (h.trace === trace) mine.push({ repo, h });
  if (!mine.length) return empty("No spans for this trace were found in the repositories you can see, in the last 24 hours. It may be older, from a service that is not sending traces here, or in a repository you cannot read.");

  mine.sort((a, b) => a.h.start - b.h.start || a.h.span.localeCompare(b.h.span));
  const t0 = mine[0].h.start;
  const end = Math.max(...mine.map((x) => x.h.start + x.h.dur));
  const bySpan = new Map(mine.map((x) => [x.h.span, x.h]));
  const depthOf = (h: Hop): number => { let d = 0, cur = h; const seen = new Set<string>(); while (cur.parent && bySpan.has(cur.parent) && !seen.has(cur.span) && d < 20) { seen.add(cur.span); cur = bySpan.get(cur.parent)!; d++; } return d; };

  const steps = process?.steps ?? [];
  // a step that only receives a queue handoff is the consumer; one that only sends is the producer
  const roles = new Map<string, "send" | "receive" | "both">();
  for (const h of process?.handoffs ?? []) if (h.kind === "queue" || h.kind === "event") {
    for (const [id, r] of [[h.from, "send"], [h.to, "receive"]] as const) roles.set(id, roles.has(id) && roles.get(id) !== r ? "both" : r);
  }
  const roleOf = (id: string) => { const r = roles.get(id); return r === "both" ? undefined : r; };
  // a step that names a route or queue claims its spans first; a step that names only a repository is reached by any span of that repository
  const stepFor = (repo: string, h: Hop) => steps.find((s) => checkable(s) && !!s.block && hopMatchesStep(s, repo, h, roleOf(s.id)))?.id;
  const spans: TraceSpanView[] = mine.map(({ repo, h }) => ({ repo, service: h.service, kind: h.kind, op: h.op, offsetMs: h.start - t0, durMs: h.dur, error: h.error, depth: depthOf(h), step: stepFor(repo, h) }));

  const stepViews: TraceStepView[] = steps.map((s) => {
    if (!checkable(s)) return { id: s.id, status: "unchecked", spans: 0, note: s.status === "restricted" ? "Not visible to you." : s.status === "manual" ? "A person does this." : "Cannot be matched to spans (it names a block that is not a route or queue)." };
    const mine = spans.filter((x) => (s.block ? x.step === s.id : x.repo === s.repo));
    if (!mine.length) return { id: s.id, status: "not-reached", spans: 0 };
    return { id: s.id, status: mine.some((x) => x.error) ? "failed" : "reached", firstOffsetMs: Math.min(...mine.map((x) => x.offsetMs)), spans: mine.length };
  });
  const sv = new Map(stepViews.map((s) => [s.id, s]));
  const reached = (id: string) => ["reached", "failed"].includes(sv.get(id)?.status ?? "");

  const handoffs: TraceHandoffView[] = (process?.handoffs ?? []).map((h) => {
    const a = sv.get(h.from), b = sv.get(h.to);
    if (!a || !b || a.status === "unchecked" || b.status === "unchecked") return { from: h.from, to: h.to, kind: h.kind, status: "unchecked" };
    if (reached(h.from) && reached(h.to)) { const after = b.firstOffsetMs! - a.firstOffsetMs!; return { from: h.from, to: h.to, kind: h.kind, status: "followed", ...(after >= 0 ? { afterMs: after } : {}) }; }
    if (reached(h.from)) return { from: h.from, to: h.to, kind: h.kind, status: "stopped", advice: ADVICE[h.kind] ?? ADVICE.http };
    return { from: h.from, to: h.to, kind: h.kind, status: "not-reached" };
  });

  const name = (id: string) => steps.find((s) => s.id === id)?.name ?? id;
  const stop = handoffs.filter((h) => h.status === "stopped").sort((a, b) => (sv.get(a.from)!.firstOffsetMs ?? 0) - (sv.get(b.from)!.firstOffsetMs ?? 0))[0];
  const failed = stepViews.filter((s) => s.status === "failed").sort((a, b) => (a.firstOffsetMs ?? 0) - (b.firstOffsetMs ?? 0))[0];
  const checked = stepViews.filter((s) => s.status !== "unchecked");
  let summary: string;
  if (!process) summary = "No process to compare against; showing the spans only.";
  else if (!checked.length) summary = "None of this process's steps can be matched to spans (they name no route or queue).";
  else if (!checked.some((s) => s.status !== "not-reached")) summary = "This request did not touch any step of this process. Try another process, or check the step blocks.";
  else if (failed && (!stop || (failed.firstOffsetMs ?? 0) <= (sv.get(stop.from)!.firstOffsetMs ?? 0))) summary = `It failed at "${name(failed.id)}" (a span ended with an error).`;
  else if (stop) summary = `It stopped after "${name(stop.from)}": "${name(stop.to)}" was never reached.`;
  else if (checked.every((s) => s.status === "reached")) summary = "It reached every step that can be checked.";
  else summary = "It reached some steps but not every one, and no handoff between them is missing; the steps not reached are on a different branch.";

  const hidden = view.hidden > 0 && mine.some((x) => x.h.parent && !bySpan.has(x.h.parent));
  const notes: string[] = ["Times come from each service's own clock, so a step in another repository can look slightly early or late."];
  if (spans.length > MAX_SPANS) notes.push(`Only the first ${MAX_SPANS} of ${spans.length} spans are shown.`);
  return { trace, found: true, startedAt: t0, totalMs: end - t0, spans: spans.slice(0, MAX_SPANS), steps: stepViews, handoffs, summary, maybeHidden: hidden, notes };
}
