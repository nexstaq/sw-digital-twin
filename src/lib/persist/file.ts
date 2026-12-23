import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AccessSettings } from "@/lib/access/views";
import type { Overrides } from "@/lib/graph/overrides";
import type { LinkDecision } from "@/lib/workspace/decisions";
import type { StoredContracts } from "@/lib/shapes/stored";
import { mergeHops, type Hop } from "@/lib/trace/types";
import type { RuntimeBucket } from "@/lib/health/signals";
import type { AlertWebhook } from "@/lib/health/alert";
import { liveEvents, pushLive } from "@/lib/live/store";
import { keepRecent, type Recording } from "@/lib/live/recording";
import { appendEvent, type TriageEvent } from "@/lib/security/activity";
import type { AgentToken } from "@/lib/security/agentToken";
import type { GateOverride, GatePolicy } from "@/lib/security/gate";
import type { DomainEntry, FindingSet, Schedule } from "@/lib/security/types";
import type { Share } from "@/lib/share/token";
import type { StoredRun } from "@/lib/sim/audit";
import { mergeBuckets } from "./memory";
import type { Persist, Snapshot, SnapshotMeta } from "./types";

const SAFE_SHA = /^[0-9a-f]{40}$/;
const SAFE_RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** JSON files under `.data/<owner>__<repo>/`. For dev and self-hosting; not safe for several writers. */
export function filePersist(root = path.join(/*turbopackIgnore: true*/ process.cwd(), ".data")): Persist {
  const dir = (repo: string) => {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.includes("..")) throw new Error("invalid repo");
    return path.join(/*turbopackIgnore: true*/ root, repo.toLowerCase().replace("/", "__"));
  };
  const readJson = async <T>(file: string, fallback: T): Promise<T> => { try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return fallback; } };
  const writeJson = async (file: string, value: unknown) => {
    await mkdir(path.dirname(/*turbopackIgnore: true*/ file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(value));
    await rename(tmp, file); // readers never see a half-written file
  };
  const sharesFile = (repo: string) => path.join(/*turbopackIgnore: true*/ dir(repo), "shares.json");
  const agentTokensFile = (repo: string) => path.join(/*turbopackIgnore: true*/ dir(repo), "agent-tokens.json");
  const alertWebhookFile = (repo: string) => path.join(/*turbopackIgnore: true*/ dir(repo), "alert-webhook.json");
  return {
    async getAccess(repo) { return readJson<AccessSettings>(path.join(/*turbopackIgnore: true*/ dir(repo), "access.json"), {}); },
    async putAccess(repo, a) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "access.json"), a); },
    async getSchedule(repo) { return readJson<Schedule | null>(path.join(/*turbopackIgnore: true*/ dir(repo), "schedule.json"), null); },
    async putSchedule(repo, s) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "schedule.json"), s); },
    async listSchedules() {
      let names: string[] = [];
      try { names = await readdir(root); } catch { return []; }
      const out: { repo: string; schedule: Schedule }[] = [];
      for (const n of names) {
        const schedule = await readJson<Schedule | null>(path.join(/*turbopackIgnore: true*/ root, n, "schedule.json"), null);
        if (schedule) out.push({ repo: n.replace("__", "/"), schedule });
      }
      return out;
    },
    async getDomains(repo) { return readJson<DomainEntry[]>(path.join(/*turbopackIgnore: true*/ dir(repo), "domains.json"), []); },
    async putDomains(repo, d) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "domains.json"), d); },
    async getAgentAllowlist(repo) { return readJson<string[]>(path.join(/*turbopackIgnore: true*/ dir(repo), "agent-allowlist.json"), []); },
    async putAgentAllowlist(repo, names) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "agent-allowlist.json"), names); },
    async getFindings(repo) { return readJson<FindingSet | null>(path.join(/*turbopackIgnore: true*/ dir(repo), "findings.json"), null); },
    async putFindings(repo, set) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "findings.json"), set); },
    async getOverrides(repo) { return readJson<Overrides>(path.join(/*turbopackIgnore: true*/ dir(repo), "overrides.json"), {}); },
    async putOverrides(repo, o) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "overrides.json"), o); },
    async listShares(repo) { return readJson<Share[]>(sharesFile(repo), []); },
    async addShare(repo, s) { await writeJson(sharesFile(repo), [...(await readJson<Share[]>(sharesFile(repo), [])), s]); },
    async revokeShare(repo, id, at) {
      const all = await readJson<Share[]>(sharesFile(repo), []);
      const s = all.find((x) => x.id === id && !x.revokedAt);
      if (!s) return false;
      s.revokedAt = at;
      await writeJson(sharesFile(repo), all);
      return true;
    },
    async getMappings(repo) { return readJson<Record<string, string>>(path.join(/*turbopackIgnore: true*/ dir(repo), "mappings.json"), {}); },
    async putMappings(repo, m) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "mappings.json"), m); },
    async putBuckets(repo, b) {
      const f = path.join(/*turbopackIgnore: true*/ dir(repo), "buckets.json");
      await writeJson(f, mergeBuckets(await readJson<RuntimeBucket[]>(f, []), b));
    },
    async getBuckets(repo, since) { return (await readJson<RuntimeBucket[]>(path.join(/*turbopackIgnore: true*/ dir(repo), "buckets.json"), [])).filter((b) => b.ts >= since); },
    async putSnapshot(repo, s) {
      if (!SAFE_SHA.test(s.sha)) throw new Error("invalid sha");
      await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "snapshots", `${s.sha}.json`), s);
    },
    async listSnapshots(repo) {
      const d = path.join(/*turbopackIgnore: true*/ dir(repo), "snapshots");
      let names: string[] = [];
      try { names = await readdir(d); } catch { return []; }
      const metas: SnapshotMeta[] = [];
      for (const n of names.filter((x) => x.endsWith(".json"))) {
        const s = await readJson<Snapshot | null>(path.join(/*turbopackIgnore: true*/ d, n), null);
        if (s) metas.push({ sha: s.sha, committedAt: s.committedAt, createdAt: s.createdAt });
      }
      return metas.sort((a, b) => a.createdAt - b.createdAt);
    },
    async getSnapshot(repo, sha) { return SAFE_SHA.test(sha) ? readJson<Snapshot | null>(path.join(/*turbopackIgnore: true*/ dir(repo), "snapshots", `${sha}.json`), null) : null; },
    sharedLive: false,
    async appendLive(repo, input, now) { return pushLive(repo, input, now); },
    async listLive(repo, opts) { return liveEvents(repo, opts?.now, opts?.afterSeq); },
    async putRecording(repo, rec) {
      const f = path.join(/*turbopackIgnore: true*/ dir(repo), "recordings.json");
      await writeJson(f, keepRecent([...(await readJson<Recording[]>(f, [])).filter((x) => x.id !== rec.id), rec]));
    },
    async listRecordings(repo) { return readJson<Recording[]>(path.join(/*turbopackIgnore: true*/ dir(repo), "recordings.json"), []); },
    async putTriageEvent(repo, e) {
      const f = path.join(/*turbopackIgnore: true*/ dir(repo), "triage-events.json");
      await writeJson(f, appendEvent(await readJson<TriageEvent[]>(f, []), e));
    },
    async getTriageEvents(repo) { return readJson<TriageEvent[]>(path.join(/*turbopackIgnore: true*/ dir(repo), "triage-events.json"), []); },
    async getGatePolicy(repo) { return readJson<GatePolicy | null>(path.join(/*turbopackIgnore: true*/ dir(repo), "gate-policy.json"), null); },
    async putGatePolicy(repo, p) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "gate-policy.json"), p); },
    async getGateOverrides(repo) { return readJson<Record<string, GateOverride>>(path.join(/*turbopackIgnore: true*/ dir(repo), "gate-overrides.json"), {}); },
    async putGateOverride(repo, prNumber, o) {
      const f = path.join(/*turbopackIgnore: true*/ dir(repo), "gate-overrides.json");
      const cur = await readJson<Record<string, GateOverride>>(f, {});
      if (o) cur[String(prNumber)] = o; else delete cur[String(prNumber)];
      await writeJson(f, cur);
    },
    async getContracts(repo) { return readJson<StoredContracts | null>(path.join(/*turbopackIgnore: true*/ dir(repo), "contracts.json"), null); },
    async putContracts(repo, c) { await writeJson(path.join(/*turbopackIgnore: true*/ dir(repo), "contracts.json"), c); },
    async putHops(repo, h, now) { const f = path.join(/*turbopackIgnore: true*/ dir(repo), "hops.json"); await writeJson(f, mergeHops(await readJson<Hop[]>(f, []), h, now)); },
    async getHops(repo, since) { return (await readJson<Hop[]>(path.join(/*turbopackIgnore: true*/ dir(repo), "hops.json"), [])).filter((h) => h.start >= since); },
    async getLinkDecisions(repo) { return readJson<Record<string, LinkDecision>>(path.join(/*turbopackIgnore: true*/ dir(repo), "link-decisions.json"), {}); },
    async putLinkDecision(repo, id, d) {
      const f = path.join(/*turbopackIgnore: true*/ dir(repo), "link-decisions.json");
      const cur = await readJson<Record<string, LinkDecision>>(f, {});
      if (d) cur[id] = d; else delete cur[id];
      await writeJson(f, cur);
    },
    async putRun(run) {
      if (!SAFE_RUN_ID.test(run.runId)) throw new Error("invalid runId");
      await writeJson(path.join(/*turbopackIgnore: true*/ dir(run.repo), "runs", `${run.runId}.json`), run);
    },
    async getRun(repo, runId) { return SAFE_RUN_ID.test(runId) ? readJson<StoredRun | null>(path.join(/*turbopackIgnore: true*/ dir(repo), "runs", `${runId}.json`), null) : null; },
    async listRuns(repo, since, until) {
      const d = path.join(/*turbopackIgnore: true*/ dir(repo), "runs");
      let names: string[] = [];
      try { names = await readdir(d); } catch { return []; }
      const metas: Omit<StoredRun, "audit">[] = [];
      for (const n of names.filter((x) => x.endsWith(".json"))) {
        const r = await readJson<StoredRun | null>(path.join(/*turbopackIgnore: true*/ d, n), null);
        if (r && r.ts >= since && r.ts <= until) metas.push({ runId: r.runId, repo: r.repo, ts: r.ts, kind: r.kind, roeHash: r.roeHash, window: r.window, approvedBy: r.approvedBy, approvedAt: r.approvedAt, head: r.head });
      }
      return metas.sort((a, b) => a.ts - b.ts);
    },
    async listAgentTokens(repo) { return readJson<AgentToken[]>(agentTokensFile(repo), []); },
    async addAgentToken(repo, t) { await writeJson(agentTokensFile(repo), [...(await readJson<AgentToken[]>(agentTokensFile(repo), [])), t]); },
    async revokeAgentToken(repo, id, at) {
      const all = await readJson<AgentToken[]>(agentTokensFile(repo), []);
      const t = all.find((x) => x.id === id && !x.revokedAt);
      if (!t) return false;
      t.revokedAt = at;
      await writeJson(agentTokensFile(repo), all);
      return true;
    },
    async getAlertWebhook(repo) { return readJson<AlertWebhook | null>(alertWebhookFile(repo), null); },
    async putAlertWebhook(repo, w) { await writeJson(alertWebhookFile(repo), w); },
  };
}
