import { neon } from "@neondatabase/serverless";
import type { AccessSettings } from "@/lib/access/views";
import type { Overrides } from "@/lib/graph/overrides";
import type { LinkDecision } from "@/lib/workspace/decisions";
import type { StoredContracts } from "@/lib/shapes/stored";
import { HOP_TTL_MS, MAX_HOPS_PER_REPO, type Hop } from "@/lib/trace/types";
import type { RuntimeBucket } from "@/lib/health/signals";
import type { AlertWebhook } from "@/lib/health/alert";
import { cleanPath, LIVE_RETAIN_MS, type LiveEvent } from "@/lib/live/events";
import { MAX_RECORDINGS, type Recording } from "@/lib/live/recording";
import { MAX_EVENTS, type TriageEvent } from "@/lib/security/activity";
import type { AgentToken } from "@/lib/security/agentToken";
import type { GateOverride, GatePolicy } from "@/lib/security/gate";
import type { DomainEntry, FindingSet, Schedule } from "@/lib/security/types";
import type { Share } from "@/lib/share/token";
import type { StoredRun } from "@/lib/sim/audit";
import { mergeBuckets } from "./memory";
import { RETENTION_MS, type Persist, type Snapshot, type SnapshotMeta } from "./types";

const SAFE_SHA = /^[0-9a-f]{40}$/;
const SAFE_NAME = /^[a-z_][a-z0-9_]{0,40}$/;

export type Sql = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

/** One statement per call over Neon's HTTP driver: no connection to hold open, which suits serverless. */
export function neonSql(url: string): Sql {
  const sql = neon(url);
  return (text, params = []) => sql.query(text, params) as Promise<Record<string, unknown>[]>;
}

/** Idempotent. `schema` isolates tests (and could isolate tenants); the name is validated because it is spliced into SQL. */
export function ddl(schema: string): string[] {
  if (!SAFE_NAME.test(schema)) throw new Error("invalid schema name");
  const s = schema;
  return [
    `CREATE SCHEMA IF NOT EXISTS ${s}`,
    `CREATE TABLE IF NOT EXISTS ${s}.buckets (
       repo text NOT NULL, source text NOT NULL, key text NOT NULL, ts bigint NOT NULL,
       errors double precision, requests double precision, p95_ms double precision, top jsonb,
       PRIMARY KEY (repo, source, key, ts))`,
    `CREATE TABLE IF NOT EXISTS ${s}.snapshots (
       repo text NOT NULL, sha text NOT NULL, committed_at text, created_at bigint NOT NULL, graph jsonb NOT NULL,
       PRIMARY KEY (repo, sha))`,
    `CREATE TABLE IF NOT EXISTS ${s}.mappings (repo text PRIMARY KEY, mappings jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.domains (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.agent_allowlist (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.gate_policy (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.gate_overrides (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.contracts (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.hops (repo text NOT NULL, trace text NOT NULL, span text NOT NULL, parent text, service text NOT NULL, kind text NOT NULL, op text NOT NULL, start bigint NOT NULL, dur bigint NOT NULL, error boolean NOT NULL, PRIMARY KEY (repo, trace, span))`,
    `CREATE INDEX IF NOT EXISTS hops_start ON ${s}.hops (repo, start DESC)`,
    `CREATE TABLE IF NOT EXISTS ${s}.link_decisions (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.access (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.schedules (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.findings (repo text PRIMARY KEY, data jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.overrides (repo text PRIMARY KEY, overrides jsonb NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${s}.shares (
       repo text NOT NULL, id text NOT NULL, hash text NOT NULL, label text, created_by text NOT NULL, created_at bigint NOT NULL, revoked_at bigint,
       PRIMARY KEY (repo, id))`,
    `CREATE TABLE IF NOT EXISTS ${s}.triage_events (
       repo text NOT NULL, id text NOT NULL, ts bigint NOT NULL, data jsonb NOT NULL,
       PRIMARY KEY (repo, id))`,
    `CREATE TABLE IF NOT EXISTS ${s}.live_events (
       id bigserial PRIMARY KEY, repo text NOT NULL, ts bigint NOT NULL, data jsonb NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS live_events_repo_id ON ${s}.live_events (repo, id)`,
    `CREATE TABLE IF NOT EXISTS ${s}.recordings (
       repo text NOT NULL, id text NOT NULL, started_at bigint NOT NULL, data jsonb NOT NULL,
       PRIMARY KEY (repo, id))`,
    `CREATE TABLE IF NOT EXISTS ${s}.runs (
       repo text NOT NULL, run_id text NOT NULL, ts bigint NOT NULL, kind text NOT NULL, roe_hash text NOT NULL,
       not_before bigint NOT NULL, not_after bigint NOT NULL, approved_by text, approved_at bigint, head text NOT NULL, audit jsonb NOT NULL,
       PRIMARY KEY (repo, run_id))`,
    `CREATE TABLE IF NOT EXISTS ${s}.agent_tokens (
       repo text NOT NULL, id text NOT NULL, hash text NOT NULL, label text, created_by text NOT NULL, created_at bigint NOT NULL, revoked_at bigint,
       PRIMARY KEY (repo, id))`,
    `CREATE TABLE IF NOT EXISTS ${s}.alert_webhook (repo text PRIMARY KEY, data jsonb NOT NULL)`,
  ];
}

const num = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));

/**
 * Postgres (Neon) implementation of `Persist`. Same semantics as the memory adapter: repo names are case-insensitive,
 * bucket writes are additive upserts (errors/requests summed, p95 = max, newest `top` wins) and buckets older than
 * RETENTION_MS are dropped on write.
 */
const LIVE_MAX = 500;

export function pgPersist(sql: Sql, schema = "twin"): Persist {
  const t = (name: string) => `${schema}.${name}`;
  let ready: Promise<void> | undefined;
  // the HTTP driver takes one statement per request: the schema first, then the tables side by side
  const init = () => (ready ??= (async () => {
    const [mk, ...tables] = ddl(schema);
    await sql(mk);
    await Promise.all(tables.map((stmt) => sql(stmt)));
  })().catch((e) => { ready = undefined; throw e; }));
  const k = (repo: string) => repo.toLowerCase();

  return {
    async getAccess(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("access")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as AccessSettings | undefined) ?? {};
    },
    async putAccess(repo, a) {
      await init();
      await sql(`INSERT INTO ${t("access")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(a)]);
    },
    async getSchedule(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("schedules")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as Schedule | undefined) ?? null;
    },
    async putSchedule(repo, sc) {
      await init();
      if (!sc) { await sql(`DELETE FROM ${t("schedules")} WHERE repo = $1`, [k(repo)]); return; }
      await sql(`INSERT INTO ${t("schedules")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(sc)]);
    },
    async listSchedules() {
      await init();
      const r = await sql(`SELECT repo, data FROM ${t("schedules")} ORDER BY repo`);
      return r.map((x) => ({ repo: String(x.repo), schedule: x.data as Schedule }));
    },
    async getDomains(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("domains")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as DomainEntry[] | undefined) ?? [];
    },
    async putDomains(repo, d) {
      await init();
      await sql(`INSERT INTO ${t("domains")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(d)]);
    },
    async getAgentAllowlist(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("agent_allowlist")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as string[] | undefined) ?? [];
    },
    async putAgentAllowlist(repo, names) {
      await init();
      await sql(`INSERT INTO ${t("agent_allowlist")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(names)]);
    },
    async getFindings(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("findings")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as FindingSet | undefined) ?? null;
    },
    async putFindings(repo, set) {
      await init();
      await sql(`INSERT INTO ${t("findings")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(set)]);
    },
    async getOverrides(repo) {
      await init();
      const r = await sql(`SELECT overrides FROM ${t("overrides")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.overrides as Overrides | undefined) ?? {};
    },
    async putOverrides(repo, o) {
      await init();
      await sql(`INSERT INTO ${t("overrides")} (repo, overrides) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET overrides = EXCLUDED.overrides`, [k(repo), JSON.stringify(o)]);
    },
    async listShares(repo) {
      await init();
      const r = await sql(`SELECT id, hash, label, created_by, created_at, revoked_at FROM ${t("shares")} WHERE repo = $1 ORDER BY created_at`, [k(repo)]);
      return r.map((x): Share => ({
        id: String(x.id), hash: String(x.hash), createdBy: String(x.created_by), createdAt: Number(x.created_at),
        ...(x.label ? { label: String(x.label) } : {}), ...(x.revoked_at ? { revokedAt: Number(x.revoked_at) } : {}),
      }));
    },
    async addShare(repo, s) {
      await init();
      await sql(`INSERT INTO ${t("shares")} (repo, id, hash, label, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)`, [k(repo), s.id, s.hash, s.label ?? null, s.createdBy, s.createdAt]);
    },
    async revokeShare(repo, id, at) {
      await init();
      const r = await sql(`UPDATE ${t("shares")} SET revoked_at = $3 WHERE repo = $1 AND id = $2 AND revoked_at IS NULL RETURNING id`, [k(repo), id, at]);
      return r.length > 0;
    },
    async getMappings(repo) {
      await init();
      const r = await sql(`SELECT mappings FROM ${t("mappings")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.mappings as Record<string, string> | undefined) ?? {};
    },
    async putMappings(repo, m) {
      await init();
      await sql(`INSERT INTO ${t("mappings")} (repo, mappings) VALUES ($1, $2::jsonb)
                 ON CONFLICT (repo) DO UPDATE SET mappings = EXCLUDED.mappings`, [k(repo), JSON.stringify(m)]);
    },
    async putBuckets(repo, incoming) {
      await init();
      const now = Date.now();
      // collapse duplicates inside the batch first: one INSERT cannot upsert the same row twice
      const rows = mergeBuckets([], incoming, now).map((b) => ({ source: b.source, key: b.key, ts: b.ts, errors: b.errors ?? null, requests: b.requests ?? null, p95_ms: b.p95Ms ?? null, top: b.top ?? null }));
      if (rows.length) {
        await sql(
          `INSERT INTO ${t("buckets")} (repo, source, key, ts, errors, requests, p95_ms, top)
           SELECT $1, r.source, r.key, r.ts, r.errors, r.requests, r.p95_ms, r.top
           FROM jsonb_to_recordset($2::jsonb) AS r(source text, key text, ts bigint, errors double precision, requests double precision, p95_ms double precision, top jsonb)
           ON CONFLICT (repo, source, key, ts) DO UPDATE SET
             errors   = CASE WHEN ${t("buckets")}.errors IS NULL AND EXCLUDED.errors IS NULL THEN NULL ELSE COALESCE(${t("buckets")}.errors, 0) + COALESCE(EXCLUDED.errors, 0) END,
             requests = CASE WHEN ${t("buckets")}.requests IS NULL AND EXCLUDED.requests IS NULL THEN NULL ELSE COALESCE(${t("buckets")}.requests, 0) + COALESCE(EXCLUDED.requests, 0) END,
             p95_ms   = GREATEST(${t("buckets")}.p95_ms, EXCLUDED.p95_ms),
             top      = COALESCE(EXCLUDED.top, ${t("buckets")}.top)`,
          [k(repo), JSON.stringify(rows)],
        );
      }
      await sql(`DELETE FROM ${t("buckets")} WHERE repo = $1 AND ts < $2`, [k(repo), now - RETENTION_MS]);
    },
    async getBuckets(repo, since) {
      await init();
      const r = await sql(`SELECT source, key, ts, errors, requests, p95_ms, top FROM ${t("buckets")} WHERE repo = $1 AND ts >= $2 ORDER BY ts`, [k(repo), since]);
      return r.map((x): RuntimeBucket => {
        const b: RuntimeBucket = { source: String(x.source), key: String(x.key), ts: Number(x.ts) };
        const errors = num(x.errors), requests = num(x.requests), p95Ms = num(x.p95_ms);
        if (errors !== undefined) b.errors = errors;
        if (requests !== undefined) b.requests = requests;
        if (p95Ms !== undefined) b.p95Ms = p95Ms;
        if (x.top) b.top = x.top as RuntimeBucket["top"];
        return b;
      });
    },
    async putSnapshot(repo, s) {
      if (!SAFE_SHA.test(s.sha)) throw new Error("invalid sha");
      await init();
      await sql(`INSERT INTO ${t("snapshots")} (repo, sha, committed_at, created_at, graph) VALUES ($1, $2, $3, $4, $5::jsonb)
                 ON CONFLICT (repo, sha) DO UPDATE SET committed_at = EXCLUDED.committed_at, created_at = EXCLUDED.created_at, graph = EXCLUDED.graph`,
        [k(repo), s.sha, s.committedAt ?? null, s.createdAt, JSON.stringify(s.graph)]);
    },
    async listSnapshots(repo): Promise<SnapshotMeta[]> {
      await init();
      const r = await sql(`SELECT sha, committed_at, created_at FROM ${t("snapshots")} WHERE repo = $1 ORDER BY created_at`, [k(repo)]);
      return r.map((x) => ({ sha: String(x.sha), ...(x.committed_at ? { committedAt: String(x.committed_at) } : {}), createdAt: Number(x.created_at) }));
    },
    async getSnapshot(repo, sha): Promise<Snapshot | null> {
      if (!SAFE_SHA.test(sha)) return null;
      await init();
      const r = await sql(`SELECT sha, committed_at, created_at, graph FROM ${t("snapshots")} WHERE repo = $1 AND sha = $2`, [k(repo), sha]);
      const x = r[0];
      return x ? { sha: String(x.sha), ...(x.committed_at ? { committedAt: String(x.committed_at) } : {}), createdAt: Number(x.created_at), graph: x.graph as Snapshot["graph"] } : null;
    },
    sharedLive: true,
    async appendLive(repo, input, now = Date.now()) {
      await init();
      const { path, ...rest } = input;
      const body = { ...rest, path: cleanPath(path), ts: now };
      const r = await sql(`INSERT INTO ${t("live_events")} (repo, ts, data) VALUES ($1, $2, $3::jsonb) RETURNING id`, [k(repo), now, JSON.stringify(body)]);
      // a live log, not an audit trail: drop what is older than the window and anything past the newest LIVE_MAX
      await sql(`DELETE FROM ${t("live_events")} WHERE repo = $1 AND (ts < $2 OR id NOT IN (SELECT id FROM ${t("live_events")} WHERE repo = $1 ORDER BY id DESC LIMIT $3))`, [k(repo), now - LIVE_RETAIN_MS, LIVE_MAX]);
      return { ...body, seq: Number(r[0]!.id) } as LiveEvent;
    },
    async listLive(repo, opts) {
      await init();
      const now = opts?.now ?? Date.now();
      const r = await sql(`SELECT id, data FROM ${t("live_events")} WHERE repo = $1 AND ts >= $2 AND id > $3 ORDER BY id DESC LIMIT $4`, [k(repo), now - LIVE_RETAIN_MS, opts?.afterSeq ?? 0, LIVE_MAX]);
      return r.reverse().map((x) => ({ ...(x.data as Omit<LiveEvent, "seq">), seq: Number(x.id) }));
    },
    async putRecording(repo, rec) {
      await init();
      await sql(`INSERT INTO ${t("recordings")} (repo, id, started_at, data) VALUES ($1, $2, $3, $4::jsonb)
                 ON CONFLICT (repo, id) DO UPDATE SET started_at = EXCLUDED.started_at, data = EXCLUDED.data`, [k(repo), rec.id, rec.startedAt, JSON.stringify(rec)]);
      await sql(`DELETE FROM ${t("recordings")} WHERE repo = $1 AND id NOT IN
                 (SELECT id FROM ${t("recordings")} WHERE repo = $1 ORDER BY started_at DESC LIMIT $2)`, [k(repo), MAX_RECORDINGS]);
    },
    async listRecordings(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("recordings")} WHERE repo = $1 ORDER BY started_at DESC`, [k(repo)]);
      return r.map((x) => x.data as Recording);
    },
    async putTriageEvent(repo, e) {
      await init();
      await sql(`INSERT INTO ${t("triage_events")} (repo, id, ts, data) VALUES ($1, $2, $3, $4::jsonb)
                 ON CONFLICT (repo, id) DO UPDATE SET ts = EXCLUDED.ts, data = EXCLUDED.data`, [k(repo), e.id, e.ts, JSON.stringify(e)]);
      // keep only the most recent MAX_EVENTS rows for this repo: a live feed, not an audit trail
      await sql(`DELETE FROM ${t("triage_events")} WHERE repo = $1 AND id NOT IN
                 (SELECT id FROM ${t("triage_events")} WHERE repo = $1 ORDER BY ts DESC LIMIT $2)`, [k(repo), MAX_EVENTS]);
    },
    async getTriageEvents(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("triage_events")} WHERE repo = $1 ORDER BY ts`, [k(repo)]);
      return r.map((x) => x.data as TriageEvent);
    },
    async getGatePolicy(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("gate_policy")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as GatePolicy | undefined) ?? null;
    },
    async putGatePolicy(repo, p) {
      await init();
      await sql(`INSERT INTO ${t("gate_policy")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(p)]);
    },
    async getGateOverrides(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("gate_overrides")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as Record<string, GateOverride> | undefined) ?? {};
    },
    async putGateOverride(repo, prNumber, o) {
      await init();
      const r = await sql(`SELECT data FROM ${t("gate_overrides")} WHERE repo = $1`, [k(repo)]);
      const cur = (r[0]?.data as Record<string, GateOverride> | undefined) ?? {};
      if (o) cur[String(prNumber)] = o; else delete cur[String(prNumber)];
      await sql(`INSERT INTO ${t("gate_overrides")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(cur)]);
    },
    async getContracts(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("contracts")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as StoredContracts | undefined) ?? null;
    },
    async putContracts(repo, c) {
      await init();
      await sql(`INSERT INTO ${t("contracts")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(c)]);
    },
    async putHops(repo, incoming, now) {
      await init();
      const rows = incoming.filter((h) => h.start >= now - HOP_TTL_MS);
      if (rows.length) {
        await sql(
          `INSERT INTO ${t("hops")} (repo, trace, span, parent, service, kind, op, start, dur, error)
           SELECT $1, r.trace, r.span, r.parent, r.service, r.kind, r.op, r.start, r.dur, r.error
           FROM jsonb_to_recordset($2::jsonb) AS r(trace text, span text, parent text, service text, kind text, op text, start bigint, dur bigint, error boolean)
           ON CONFLICT (repo, trace, span) DO NOTHING`,
          [k(repo), JSON.stringify(rows)],
        );
      }
      await sql(`DELETE FROM ${t("hops")} WHERE repo = $1 AND start < $2`, [k(repo), now - HOP_TTL_MS]);
      await sql(`DELETE FROM ${t("hops")} WHERE repo = $1 AND (trace, span) NOT IN (SELECT trace, span FROM ${t("hops")} WHERE repo = $1 ORDER BY start DESC LIMIT ${MAX_HOPS_PER_REPO})`, [k(repo)]);
    },
    async getHops(repo, since) {
      await init();
      const r = await sql(`SELECT trace, span, parent, service, kind, op, start, dur, error FROM ${t("hops")} WHERE repo = $1 AND start >= $2 ORDER BY start DESC LIMIT ${MAX_HOPS_PER_REPO}`, [k(repo), since]);
      return r.map((x): Hop => ({ trace: String(x.trace), span: String(x.span), ...(x.parent ? { parent: String(x.parent) } : {}), service: String(x.service), kind: x.kind as Hop["kind"], op: String(x.op), start: Number(x.start), dur: Number(x.dur), error: !!x.error }));
    },
    async getLinkDecisions(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("link_decisions")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as Record<string, LinkDecision> | undefined) ?? {};
    },
    async putLinkDecision(repo, id, d) {
      await init();
      const r = await sql(`SELECT data FROM ${t("link_decisions")} WHERE repo = $1`, [k(repo)]);
      const cur = (r[0]?.data as Record<string, LinkDecision> | undefined) ?? {};
      if (d) cur[id] = d; else delete cur[id];
      await sql(`INSERT INTO ${t("link_decisions")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(cur)]);
    },
    async putRun(run) {
      await init();
      await sql(
        `INSERT INTO ${t("runs")} (repo, run_id, ts, kind, roe_hash, not_before, not_after, approved_by, approved_at, head, audit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         ON CONFLICT (repo, run_id) DO UPDATE SET ts = EXCLUDED.ts, head = EXCLUDED.head, audit = EXCLUDED.audit`,
        [k(run.repo), run.runId, run.ts, run.kind, run.roeHash, run.window.notBefore, run.window.notAfter, run.approvedBy ?? null, run.approvedAt ?? null, run.head, JSON.stringify(run.audit)],
      );
    },
    async getRun(repo, runId) {
      await init();
      const r = await sql(`SELECT * FROM ${t("runs")} WHERE repo = $1 AND run_id = $2`, [k(repo), runId]);
      const x = r[0];
      if (!x) return null;
      return {
        runId: String(x.run_id), repo: String(x.repo), ts: Number(x.ts), kind: x.kind as StoredRun["kind"], roeHash: String(x.roe_hash),
        window: { notBefore: Number(x.not_before), notAfter: Number(x.not_after) },
        ...(x.approved_by ? { approvedBy: String(x.approved_by) } : {}), ...(x.approved_at ? { approvedAt: Number(x.approved_at) } : {}),
        head: String(x.head), audit: x.audit as StoredRun["audit"],
      };
    },
    async listRuns(repo, since, until) {
      await init();
      const r = await sql(
        `SELECT repo, run_id, ts, kind, roe_hash, not_before, not_after, approved_by, approved_at, head FROM ${t("runs")}
         WHERE repo = $1 AND ts >= $2 AND ts <= $3 ORDER BY ts`,
        [k(repo), since, until],
      );
      return r.map((x) => ({
        runId: String(x.run_id), repo: String(x.repo), ts: Number(x.ts), kind: x.kind as StoredRun["kind"], roeHash: String(x.roe_hash),
        window: { notBefore: Number(x.not_before), notAfter: Number(x.not_after) },
        ...(x.approved_by ? { approvedBy: String(x.approved_by) } : {}), ...(x.approved_at ? { approvedAt: Number(x.approved_at) } : {}),
        head: String(x.head),
      }));
    },
    async listAgentTokens(repo) {
      await init();
      const r = await sql(`SELECT id, hash, label, created_by, created_at, revoked_at FROM ${t("agent_tokens")} WHERE repo = $1 ORDER BY created_at`, [k(repo)]);
      return r.map((x): AgentToken => ({
        id: String(x.id), hash: String(x.hash), createdBy: String(x.created_by), createdAt: Number(x.created_at),
        ...(x.label ? { label: String(x.label) } : {}), ...(x.revoked_at ? { revokedAt: Number(x.revoked_at) } : {}),
      }));
    },
    async addAgentToken(repo, t2) {
      await init();
      await sql(`INSERT INTO ${t("agent_tokens")} (repo, id, hash, label, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)`, [k(repo), t2.id, t2.hash, t2.label ?? null, t2.createdBy, t2.createdAt]);
    },
    async revokeAgentToken(repo, id, at) {
      await init();
      const r = await sql(`UPDATE ${t("agent_tokens")} SET revoked_at = $3 WHERE repo = $1 AND id = $2 AND revoked_at IS NULL RETURNING id`, [k(repo), id, at]);
      return r.length > 0;
    },
    async getAlertWebhook(repo) {
      await init();
      const r = await sql(`SELECT data FROM ${t("alert_webhook")} WHERE repo = $1`, [k(repo)]);
      return (r[0]?.data as AlertWebhook | undefined) ?? null;
    },
    async putAlertWebhook(repo, w) {
      await init();
      if (!w) { await sql(`DELETE FROM ${t("alert_webhook")} WHERE repo = $1`, [k(repo)]); return; }
      await sql(`INSERT INTO ${t("alert_webhook")} (repo, data) VALUES ($1, $2::jsonb) ON CONFLICT (repo) DO UPDATE SET data = EXCLUDED.data`, [k(repo), JSON.stringify(w)]);
    },
  };
}
