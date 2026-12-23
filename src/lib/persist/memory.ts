import type { AccessSettings } from "@/lib/access/views";
import type { Overrides } from "@/lib/graph/overrides";
import type { LinkDecision } from "@/lib/workspace/decisions";
import type { StoredContracts } from "@/lib/shapes/stored";
import { mergeHops, type Hop } from "@/lib/trace/types";
import type { RuntimeBucket } from "@/lib/health/signals";
import type { AlertWebhook } from "@/lib/health/alert";
import { appendEvent, type TriageEvent } from "@/lib/security/activity";
import type { AgentToken } from "@/lib/security/agentToken";
import type { GateOverride, GatePolicy } from "@/lib/security/gate";
import type { DomainEntry, FindingSet, Schedule } from "@/lib/security/types";
import { liveEvents, pushLive } from "@/lib/live/store";
import { keepRecent, type Recording } from "@/lib/live/recording";
import type { Share } from "@/lib/share/token";
import type { StoredRun } from "@/lib/sim/audit";
import { RETENTION_MS, type Persist, type Snapshot } from "./types";

/** Merge `incoming` into `existing` (same source+key+ts => summed rates, max latency, newest issue list). Also drops expired buckets. */
export function mergeBuckets(existing: RuntimeBucket[], incoming: RuntimeBucket[], now = Date.now()): RuntimeBucket[] {
  const map = new Map<string, RuntimeBucket>();
  const add = (b: RuntimeBucket, sum: boolean) => {
    if (b.ts < now - RETENTION_MS) return;
    const k = `${b.source}\u0000${b.key}\u0000${b.ts}`;
    const cur = map.get(k);
    if (!cur) return void map.set(k, { ...b });
    if (!sum) return void map.set(k, { ...b });
    map.set(k, {
      ...cur,
      errors: cur.errors === undefined && b.errors === undefined ? undefined : (cur.errors ?? 0) + (b.errors ?? 0),
      requests: cur.requests === undefined && b.requests === undefined ? undefined : (cur.requests ?? 0) + (b.requests ?? 0),
      p95Ms: cur.p95Ms === undefined ? b.p95Ms : b.p95Ms === undefined ? cur.p95Ms : Math.max(cur.p95Ms, b.p95Ms),
      top: b.top ?? cur.top,
    });
  };
  for (const b of existing) add(b, false);
  for (const b of incoming) add(b, true);
  return [...map.values()].sort((a, b) => a.ts - b.ts);
}

export function memoryPersist(): Persist {
  const buckets = new Map<string, RuntimeBucket[]>();
  const snaps = new Map<string, Map<string, Snapshot>>();
  const maps = new Map<string, Record<string, string>>();
  const ovr = new Map<string, Overrides>();
  const shares = new Map<string, Share[]>();
  const agentTokens = new Map<string, AgentToken[]>();
  const alertWebhooks = new Map<string, AlertWebhook>();
  const found = new Map<string, FindingSet>();
  const doms = new Map<string, DomainEntry[]>();
  const agents = new Map<string, string[]>();
  const sched = new Map<string, Schedule>();
  const acc = new Map<string, AccessSettings>();
  const events = new Map<string, TriageEvent[]>();
  const recs = new Map<string, Recording[]>();
  const gatePolicy = new Map<string, GatePolicy>();
  const gateOverrides = new Map<string, Record<string, GateOverride>>();
  const linkDecisions = new Map<string, Record<string, LinkDecision>>();
  const contracts = new Map<string, StoredContracts>();
  const hops = new Map<string, Hop[]>();
  const runs = new Map<string, Map<string, StoredRun>>();
  const k = (r: string) => r.toLowerCase();
  return {
    async getAccess(repo) { return { ...(acc.get(k(repo)) ?? {}) }; },
    async putAccess(repo, a) { acc.set(k(repo), { ...a }); },
    async getSchedule(repo) { return structuredClone(sched.get(k(repo)) ?? null); },
    async putSchedule(repo, s) { if (s) sched.set(k(repo), structuredClone(s)); else sched.delete(k(repo)); },
    async listSchedules() { return [...sched].map(([repo, schedule]) => ({ repo, schedule: structuredClone(schedule) })); },
    async getDomains(repo) { return structuredClone(doms.get(k(repo)) ?? []); },
    async putDomains(repo, d) { doms.set(k(repo), structuredClone(d)); },
    async getAgentAllowlist(repo) { return [...(agents.get(k(repo)) ?? [])]; },
    async putAgentAllowlist(repo, names) { agents.set(k(repo), [...names]); },
    async getFindings(repo) { return structuredClone(found.get(k(repo)) ?? null); },
    async putFindings(repo, set) { found.set(k(repo), structuredClone(set)); },
    async getOverrides(repo) { return structuredClone(ovr.get(k(repo)) ?? {}); },
    async putOverrides(repo, o) { ovr.set(k(repo), structuredClone(o)); },
    async listShares(repo) { return structuredClone(shares.get(k(repo)) ?? []); },
    async addShare(repo, s) { shares.set(k(repo), [...(shares.get(k(repo)) ?? []), structuredClone(s)]); },
    async revokeShare(repo, id, at) {
      const s = shares.get(k(repo))?.find((x) => x.id === id && !x.revokedAt);
      if (!s) return false;
      s.revokedAt = at;
      return true;
    },
    async getMappings(repo) { return { ...(maps.get(k(repo)) ?? {}) }; },
    async putMappings(repo, m) { maps.set(k(repo), { ...m }); },
    async putBuckets(repo, b) { buckets.set(k(repo), mergeBuckets(buckets.get(k(repo)) ?? [], b)); },
    async getBuckets(repo, since) { return (buckets.get(k(repo)) ?? []).filter((b) => b.ts >= since); },
    async putSnapshot(repo, s) { (snaps.get(k(repo)) ?? snaps.set(k(repo), new Map()).get(k(repo))!).set(s.sha, s); },
    async listSnapshots(repo) { return [...(snaps.get(k(repo))?.values() ?? [])].map((s) => ({ sha: s.sha, committedAt: s.committedAt, createdAt: s.createdAt })).sort((a, b) => a.createdAt - b.createdAt); },
    async getSnapshot(repo, sha) { return snaps.get(k(repo))?.get(sha) ?? null; },
    sharedLive: false,
    async appendLive(repo, input, now) { return pushLive(repo, input, now); },
    async listLive(repo, opts) { return liveEvents(repo, opts?.now, opts?.afterSeq); },
    async putRecording(repo, rec) { recs.set(k(repo), keepRecent([...(recs.get(k(repo)) ?? []).filter((x) => x.id !== rec.id), structuredClone(rec)])); },
    async listRecordings(repo) { return structuredClone(recs.get(k(repo)) ?? []); },
    async putTriageEvent(repo, e) { events.set(k(repo), appendEvent(events.get(k(repo)) ?? [], e)); },
    async getTriageEvents(repo) { return structuredClone(events.get(k(repo)) ?? []); },
    async getGatePolicy(repo) { return structuredClone(gatePolicy.get(k(repo)) ?? null); },
    async putGatePolicy(repo, p) { gatePolicy.set(k(repo), structuredClone(p)); },
    async getGateOverrides(repo) { return structuredClone(gateOverrides.get(k(repo)) ?? {}); },
    async putGateOverride(repo, prNumber, o) {
      const cur = { ...(gateOverrides.get(k(repo)) ?? {}) };
      if (o) cur[String(prNumber)] = structuredClone(o); else delete cur[String(prNumber)];
      gateOverrides.set(k(repo), cur);
    },
    async getContracts(repo) { const c = contracts.get(k(repo)); return c ? structuredClone(c) : null; },
    async putContracts(repo, c) { contracts.set(k(repo), structuredClone(c)); },
    async putHops(repo, h, now) { hops.set(k(repo), mergeHops(hops.get(k(repo)) ?? [], structuredClone(h), now)); },
    async getHops(repo, since) { return structuredClone((hops.get(k(repo)) ?? []).filter((h) => h.start >= since)); },
    async getLinkDecisions(repo) { return structuredClone(linkDecisions.get(k(repo)) ?? {}); },
    async putLinkDecision(repo, id, d) {
      const cur = { ...(linkDecisions.get(k(repo)) ?? {}) };
      if (d) cur[id] = structuredClone(d); else delete cur[id];
      linkDecisions.set(k(repo), cur);
    },
    async putRun(run) { (runs.get(k(run.repo)) ?? runs.set(k(run.repo), new Map()).get(k(run.repo))!).set(run.runId, structuredClone(run)); },
    async getRun(repo, runId) { return structuredClone(runs.get(k(repo))?.get(runId) ?? null); },
    async listRuns(repo, since, until) {
      return [...(runs.get(k(repo))?.values() ?? [])]
        .filter((r) => r.ts >= since && r.ts <= until)
        .sort((a, b) => a.ts - b.ts)
        .map((r) => structuredClone({ runId: r.runId, repo: r.repo, ts: r.ts, kind: r.kind, roeHash: r.roeHash, window: r.window, approvedBy: r.approvedBy, approvedAt: r.approvedAt, head: r.head }));
    },
    async listAgentTokens(repo) { return structuredClone(agentTokens.get(k(repo)) ?? []); },
    async addAgentToken(repo, t) { agentTokens.set(k(repo), [...(agentTokens.get(k(repo)) ?? []), structuredClone(t)]); },
    async revokeAgentToken(repo, id, at) {
      const t = agentTokens.get(k(repo))?.find((x) => x.id === id && !x.revokedAt);
      if (!t) return false;
      t.revokedAt = at;
      return true;
    },
    async getAlertWebhook(repo) { return structuredClone(alertWebhooks.get(k(repo)) ?? null); },
    async putAlertWebhook(repo, w) { if (w) alertWebhooks.set(k(repo), structuredClone(w)); else alertWebhooks.delete(k(repo)); },
  };
}
