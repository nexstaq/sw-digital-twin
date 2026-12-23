import type { LinkDecision } from "@/lib/workspace/decisions";
import type { Block, Contract } from "./blocks";
import { compareShapes, fnv, type Comparison, type Verdict } from "./compare";
import type { Shape, UnknownShape } from "./types";

/**
 * Pair each producer with the consumer at the other end of the same handoff, and compare what is sent with what is expected.
 *  - HTTP: a call to a route (same method, path matching with `{id}` as a wildcard). Two checks: the request body, and the response.
 *  - Queue / event: a send / emit and a receive / listen with the same key (the same topic, queue or event name).
 * Only repositories the caller passes in are used, so a viewer's pairing never includes a repository they cannot read.
 */
export interface Endpoint { repo: string; block: string; path: string; lines: string }
export interface Check { label: string; producer: Contract["shape"]; consumer: Contract["shape"]; comparison: Comparison }
export type Review = "unreviewed" | "confirmed" | "rejected" | "stale";
export interface HandoffCheck {
  id: string;
  key: string;
  kind: "http" | "queue" | "event";
  from: Endpoint;
  to: Endpoint;
  checks: Check[];
  /** the worst of its checks: mismatch, then unknown, then compatible, then match */
  verdict: Verdict;
  /** changes when any check's verdict or differences change */
  fingerprint: string;
  review: Review;
  decidedBy?: string;
  decidedAt?: number;
  /** the person confirmed this while the comparison looked different (see `review: "stale"`) */
  note?: string;
}
export interface Unmatched { repo: string; block: string; kind: Block["kind"]; path: string; lines: string; reason: string }
export interface RepoBlocks { repo: string; blocks: Block[] }

const ORDER: Verdict[] = ["match", "compatible", "unknown", "mismatch"];
const worst = (vs: Verdict[]): Verdict => vs.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "match" as Verdict);

const unknown = (reason: string): UnknownShape => ({ unknown: true, reason });
/** a shape that says something: not an unknown, and not a shape whose whole value could not be worked out */
const isShape = (s: Contract["shape"]): s is Shape => !("unknown" in s) && s.root.k !== "unknown";

/** an id that stays the same while the same two places stay connected, and is short enough to store */
export function handoffId(key: string, from: Endpoint, to: Endpoint): string {
  return `shape:${key.slice(0, 50)}|${fnv(`${key}|${from.repo}:${from.path}:${from.block}>${to.repo}:${to.path}:${to.block}`)}`;
}

/** `/api/orders/{id}` vs `/api/orders/123` vs `/api/orders/{orderId}`: a placeholder on either side matches any one segment */
export function pathMatches(a: string, b: string): boolean {
  const x = a.split("/"), y = b.split("/");
  if (x.length !== y.length) return false;
  return x.every((s, i) => s === y[i] || /^\{.*\}$/.test(s) || /^\{.*\}$/.test(y[i]));
}

/** a route's successful responses as one shape: several different 2xx bodies are a union; any unreadable one makes it partial */
function responseOf(route: Block): { shape: Contract["shape"]; labels: string[] } {
  const own = route.outputs.filter((c) => !c.label.endsWith("(documented)"));
  const docs = route.outputs.filter((c) => c.label.endsWith("(documented)"));
  const known = own.filter((c) => isShape(c.shape));
  if (!known.length) {
    const doc = docs.find((c) => isShape(c.shape));
    if (doc) return { shape: doc.shape, labels: [doc.label] };
    return { shape: own[0]?.shape ?? unknown("The route's response could not be found."), labels: own.map((c) => c.label) };
  }
  const shapes = known.map((c) => c.shape as Shape);
  const partial = shapes.some((s) => s.partial) || own.length > known.length;
  const first = shapes[0];
  if (shapes.length === 1 && !partial) return { shape: first, labels: [known[0].label] };
  return {
    shape: { ...first, name: "response", root: shapes.length === 1 ? first.root : { k: "union", of: shapes.map((s) => s.root) }, confidence: "medium", partial: partial || undefined, source: shapes.some((s) => s.source === "inferred") ? "inferred" : first.source },
    labels: known.map((c) => c.label),
  };
}

const requestOf = (b: Block, side: "outputs" | "inputs") => b[side].find((c) => c.label.startsWith("request body") && !c.label.includes("documented"));

function httpPairs(items: { repo: string; b: Block }[]): { handoffs: HandoffCheck[]; unmatched: Unmatched[] } {
  const handoffs: HandoffCheck[] = [];
  const routes = items.filter((x) => x.b.kind === "http-route");
  const calls = items.filter((x) => x.b.kind === "http-call");
  const unmatched: Unmatched[] = [];
  const parse = (key: string) => { const m = /^http:(\S+) (.*)$/.exec(key); return m ? { method: m[1], path: m[2] } : null; };
  for (const call of calls) {
    const ck = parse(call.b.key);
    const ep = (x: { repo: string; b: Block }): Endpoint => ({ repo: x.repo, block: x.b.name, path: x.b.path, lines: x.b.lines });
    if (!ck || ck.path === "?") { unmatched.push({ ...ep(call), kind: call.b.kind, reason: "The URL cannot be read from the code, so this call cannot be matched to a route." }); continue; }
    const hits = routes.filter((r) => { const rk = parse(r.b.key); return rk && rk.method === ck.method && pathMatches(rk.path, ck.path); });
    if (!hits.length) { unmatched.push({ ...ep(call), kind: call.b.kind, reason: "No route with this method and path was found in the repositories read (it may be a third-party API)." }); continue; }
    for (const route of hits) {
      const checks: Check[] = [];
      const sent = requestOf(call.b, "outputs"), expected = requestOf(route.b, "inputs");
      if (expected) {
        const producer = sent?.shape ?? unknown("This call sends no JSON body, but the route reads one.");
        checks.push({ label: "request body", producer, consumer: expected.shape, comparison: compareShapes(producer, expected.shape) });
      }
      const back = call.b.inputs.find((c) => c.label === "response");
      if (back) {
        const r = responseOf(route.b);
        const label = r.labels.some((l) => l.endsWith("(documented)")) ? "response (from the API document)" : "response";
        checks.push({ label, producer: r.shape, consumer: back.shape, comparison: compareShapes(r.shape, back.shape) });
      }
      if (!checks.length) continue;
      handoffs.push(make("http", `http:${ck.method} ${parse(route.b.key)!.path}`, ep(call), ep(route), checks));
    }
  }
  return { handoffs, unmatched };
}

function msgPairs(items: { repo: string; b: Block }[]): { handoffs: HandoffCheck[]; unmatched: Unmatched[] } {
  const handoffs: HandoffCheck[] = [];
  const unmatched: Unmatched[] = [];
  const send = items.filter((x) => x.b.kind === "queue-send" || x.b.kind === "event-emit");
  const recv = items.filter((x) => x.b.kind === "queue-receive" || x.b.kind === "event-listen");
  const ep = (x: { repo: string; b: Block }): Endpoint => ({ repo: x.repo, block: x.b.name, path: x.b.path, lines: x.b.lines });
  const word = (b: Block) => (b.kind.startsWith("queue") ? "queue topic" : "event name");
  for (const p of send) {
    if (p.b.key.includes("?")) { unmatched.push({ ...ep(p), kind: p.b.kind, reason: `The ${word(p.b)} is not written out in the code, so this cannot be matched to a consumer.` }); continue; }
    const hits = recv.filter((r) => r.b.key === p.b.key);
    if (!hits.length) unmatched.push({ ...ep(p), kind: p.b.kind, reason: `Nothing in the repositories read consumes ${p.b.key.replace(/^(queue|event):/, "")}.` });
    for (const r of hits) {
      const prod = p.b.outputs[0]?.shape ?? unknown("No payload was found.");
      const cons = r.b.inputs[0]?.shape ?? unknown("No payload is read.");
      handoffs.push(make(p.b.kind.startsWith("queue") ? "queue" : "event", p.b.key, ep(p), ep(r), [{ label: "payload", producer: prod, consumer: cons, comparison: compareShapes(prod, cons) }]));
    }
  }
  for (const r of recv) {
    if (r.b.key.includes("?")) unmatched.push({ ...ep(r), kind: r.b.kind, reason: r.b.notes[0] ?? `The ${word(r.b)} is not known, so no producer can be matched to this consumer.` });
    else if (!send.some((p) => p.b.key === r.b.key)) unmatched.push({ ...ep(r), kind: r.b.kind, reason: `Nothing in the repositories read sends to ${r.b.key.replace(/^(queue|event):/, "")}.` });
  }
  return { handoffs, unmatched };
}

function make(kind: HandoffCheck["kind"], key: string, from: Endpoint, to: Endpoint, checks: Check[]): HandoffCheck {
  return { id: handoffId(key, from, to), key, kind, from, to, checks, verdict: worst(checks.map((c) => c.comparison.verdict)), fingerprint: fnv(checks.map((c) => `${c.label}:${c.comparison.fingerprint}`).join("|")), review: "unreviewed" };
}

export function pairHandoffs(repos: RepoBlocks[]): { handoffs: HandoffCheck[]; unmatched: Unmatched[] } {
  const items = repos.flatMap((r) => r.blocks.map((b) => ({ repo: r.repo, b })));
  const a = httpPairs(items), m = msgPairs(items);
  const handoffs = [...a.handoffs, ...m.handoffs].sort((x, y) => x.id.localeCompare(y.id));
  return { handoffs, unmatched: [...a.unmatched, ...m.unmatched] };
}

/**
 * Lay people's decisions over the checks. A decision records the fingerprint of the comparison the person saw; if the comparison has
 * changed since, the handoff is "stale" and needs looking at again, so a confirmation never vouches for code it was not given for.
 */
export function applyDecisions(handoffs: HandoffCheck[], decisions: Record<string, LinkDecision>): HandoffCheck[] {
  return handoffs.map((h) => {
    const d = decisions[h.id];
    if (!d) return h;
    const base = { ...h, decidedBy: d.by, decidedAt: d.at };
    if (d.seen && d.seen !== h.fingerprint) return { ...base, review: "stale", note: `${d.status === "rejected" ? "Rejected" : "Confirmed"} by ${d.by}, but the comparison has changed since.` };
    return { ...base, review: d.status };
  });
}

/** the decision to store when a person confirms or rejects a handoff as they see it now */
export function decisionFor(h: HandoffCheck, status: "confirmed" | "rejected", by: string, at: number, label?: string): LinkDecision {
  return { status, by, at, seen: h.fingerprint, ...(label ? { label } : {}) };
}
