import type { TwinGraph } from "@/lib/graph/types";
import type { AccessSettings } from "@/lib/access/views";
import type { Overrides } from "@/lib/graph/overrides";
import type { RuntimeBucket } from "@/lib/health/signals";
import type { AlertWebhook } from "@/lib/health/alert";
import type { TriageEvent } from "@/lib/security/activity";
import type { AgentToken } from "@/lib/security/agentToken";
import type { GateOverride, GatePolicy } from "@/lib/security/gate";
import type { StoredRun } from "@/lib/sim/audit";
import type { DomainEntry, FindingSet, Schedule } from "@/lib/security/types";
import type { LiveEvent, LiveEventInput } from "@/lib/live/events";
import type { Recording } from "@/lib/live/recording";
import type { Share } from "@/lib/share/token";
import type { LinkDecision } from "@/lib/workspace/decisions";
import type { StoredContracts } from "@/lib/shapes/stored";
import type { Hop } from "@/lib/trace/types";

export interface SnapshotMeta { sha: string; committedAt?: string; createdAt: number }
export interface Snapshot extends SnapshotMeta { graph: TwinGraph }

/**
 * Everything we keep. Deliberately small: compact rollups and graph structure, never raw telemetry or source.
 * Dev/self-host use the file or memory adapter; production swaps in Blob/Postgres behind this same interface.
 */
export interface Persist {
  /** merge by (source, key, ts); additive fields are summed so several OTLP batches can land in one bucket */
  putBuckets(repo: string, buckets: RuntimeBucket[]): Promise<void>;
  getBuckets(repo: string, sinceTs: number): Promise<RuntimeBucket[]>;
  putSnapshot(repo: string, snap: Snapshot): Promise<void>;
  listSnapshots(repo: string): Promise<SnapshotMeta[]>;
  getSnapshot(repo: string, sha: string): Promise<Snapshot | null>;
  /** confirmed signal -> node mappings, shared by everyone who can see the repo */
  getMappings(repo: string): Promise<Record<string, string>>;
  putMappings(repo: string, mappings: Record<string, string>): Promise<void>;
  /** human corrections to the map (rename, re-describe, hide); survive re-scans */
  getOverrides(repo: string): Promise<Overrides>;
  putOverrides(repo: string, overrides: Overrides): Promise<void>;
  /** the latest security scan: findings only (path, line, rule, reason), never source code or a secret's value */
  getFindings(repo: string): Promise<FindingSet | null>;
  putFindings(repo: string, set: FindingSet): Promise<void>;
  /** domains maintainers asked us to test, with their ownership proof (the token is public by design) */
  getDomains(repo: string): Promise<DomainEntry[]>;
  putDomains(repo: string, domains: DomainEntry[]): Promise<void>;
  /** account/co-author names a maintainer has told us to recognise as an agent, on top of the built-in known ones (Z0) */
  getAgentAllowlist(repo: string): Promise<string[]>;
  putAgentAllowlist(repo: string, names: string[]): Promise<void>;
  /** who may open each view of the repo; only the choices a maintainer made (the rest are the views' defaults) */
  getAccess(repo: string): Promise<AccessSettings>;
  putAccess(repo: string, settings: AccessSettings): Promise<void>;
  /** automatic re-scan settings; null removes the schedule */
  getSchedule(repo: string): Promise<Schedule | null>;
  putSchedule(repo: string, schedule: Schedule | null): Promise<void>;
  /** every repo that has a schedule, for the cron job */
  listSchedules(): Promise<{ repo: string; schedule: Schedule }[]>;
  /** read-only share links; only hashes are stored */
  listShares(repo: string): Promise<Share[]>;
  addShare(repo: string, share: Share): Promise<void>;
  /** false when there is no such live link */
  revokeShare(repo: string, id: string, at: number): Promise<boolean>;
  /** the Triage dashboard's live feed: one incremental scan's result, oldest first. Append-only, capped at MAX_EVENTS. */
  putTriageEvent(repo: string, event: TriageEvent): Promise<void>;
  getTriageEvents(repo: string): Promise<TriageEvent[]>;
  /** the security gate for agent-authored PRs (Z1); absent means the gate is off (DEFAULT_GATE_POLICY) */
  getGatePolicy(repo: string): Promise<GatePolicy | null>;
  putGatePolicy(repo: string, policy: GatePolicy): Promise<void>;
  /** a human's override past the gate, keyed by PR number; null removes it */
  getGateOverrides(repo: string): Promise<Record<string, GateOverride>>;
  putGateOverride(repo: string, prNumber: number, override: GateOverride | null): Promise<void>;
  /** what people decided about detected cross-application links, kept with the workspace's home repo; null removes a decision. Stamped with who and when. */
  getLinkDecisions(repo: string): Promise<Record<string, LinkDecision>>;
  putLinkDecision(repo: string, linkId: string, decision: LinkDecision | null): Promise<void>;
  /** the data shapes a scan found crossing boundaries (routes, calls, queues, events) for the repo's latest scanned commit; replaced on each scan */
  getContracts(repo: string): Promise<StoredContracts | null>;
  putContracts(repo: string, contracts: StoredContracts): Promise<void>;
  /** request steps for following a request across repositories; expired and repeated ones are dropped, the newest kept (see src/lib/trace/types.ts) */
  putHops(repo: string, hops: Hop[], now: number): Promise<void>;
  getHops(repo: string, sinceTs: number): Promise<Hop[]>;
  /** one simulation/authorised run's audit log, kept past the run itself so a compliance report can re-verify it later (Z3, B19) */
  putRun(run: StoredRun): Promise<void>;
  getRun(repo: string, runId: string): Promise<StoredRun | null>;
  /** metadata only (never the full audit log) for every run in [sinceTs, untilTs], oldest first */
  listRuns(repo: string, sinceTs: number, untilTs: number): Promise<Omit<StoredRun, "audit">[]>;
  /** Z5: tokens an agent platform's own tooling can use to trigger a scan directly, without a GitHub webhook; only hashes are stored */
  listAgentTokens(repo: string): Promise<AgentToken[]>;
  addAgentToken(repo: string, token: AgentToken): Promise<void>;
  /** false when there is no such live token */
  revokeAgentToken(repo: string, id: string, at: number): Promise<boolean>;
  /** T2: the one outbound alert webhook configured per repo; null removes it. Includes the per-series last-alerted state, so a check is idempotent. */
  getAlertWebhook(repo: string): Promise<AlertWebhook | null>;
  putAlertWebhook(repo: string, webhook: AlertWebhook | null): Promise<void>;
  /** Phase 4: recorded agent build sessions (paths and tool names only), newest first, capped at MAX_RECORDINGS. Upserts by session id. */
  /**
   * B2: the live agent log. Shared by every server instance when Postgres is configured (`sharedLive`), otherwise one process's memory.
   * Keeps the last 30 minutes and at most 500 events per repo. `seq` only ever increases, so a viewer asks for "after the last one I saw".
   */
  readonly sharedLive: boolean;
  appendLive(repo: string, input: LiveEventInput, now?: number): Promise<LiveEvent>;
  listLive(repo: string, opts?: { afterSeq?: number; now?: number }): Promise<LiveEvent[]>;
  putRecording(repo: string, rec: Recording): Promise<void>;
  listRecordings(repo: string): Promise<Recording[]>;
}

export const RETENTION_MS = 7 * 24 * 3_600_000;
export const BUCKET_MS = 5 * 60_000;
