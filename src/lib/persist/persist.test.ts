import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { RuntimeBucket } from "@/lib/health/signals";
import { fixtureGraph } from "@/lib/graph/fixture";
import { MAX_EVENTS, type TriageEvent } from "@/lib/security/activity";
import type { StoredRun } from "@/lib/sim/audit";
import { filePersist } from "./file";
import { memoryPersist, mergeBuckets } from "./memory";
import { neonSql, pgPersist, type Sql } from "./pg";
import type { Persist } from "./types";

const NOW = Date.now();
const b = (o: Partial<RuntimeBucket> = {}): RuntimeBucket => ({ source: "otlp", key: "api", ts: NOW - 600_000, errors: 1, requests: 10, p95Ms: 50, ...o });
const SHA = "a".repeat(40);

describe("mergeBuckets", () => {
  it("sums additive rates, takes max latency, keeps distinct buckets apart", () => {
    const m = mergeBuckets([b()], [b({ errors: 2, requests: 5, p95Ms: 80 }), b({ ts: NOW - 300_000 })], NOW);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ errors: 3, requests: 15, p95Ms: 80 });
  });
  it("drops buckets past retention and is ordered by time", () => {
    const m = mergeBuckets([b({ ts: NOW - 8 * 86_400_000 })], [b({ ts: NOW - 10 }), b({ ts: NOW - 1000 })], NOW);
    expect(m.map((x) => x.ts)).toEqual([NOW - 1000, NOW - 10]);
  });
  it("does not invent fields that were never reported", () => {
    expect(mergeBuckets([], [{ source: "s", key: "k", ts: NOW, errors: 3 }], NOW)[0].requests).toBeUndefined();
  });
});

const contract = (name: string, make: () => Persist) => describe(`${name} adapter`, () => {
  it("stores the latest security scan per repo (case-insensitive), replacing the previous one", async () => {
    const p = make();
    expect(await p.getFindings("acme/shop")).toBeNull();
    const set = { repo: "acme/shop", sha: "a".repeat(40), scannedAt: 1, findings: [], stats: { files: 3, packages: 2, lockfiles: 1 }, warnings: ["w"] };
    await p.putFindings("Acme/Shop", set);
    expect(await p.getFindings("acme/shop")).toEqual(set);
    await p.putFindings("acme/shop", { ...set, scannedAt: 2, warnings: [] });
    expect((await p.getFindings("acme/shop"))!.scannedAt).toBe(2);
    expect(await p.getFindings("other/repo")).toBeNull();
  });
  it("stores access choices per repo (case-insensitive), replacing them wholesale", async () => {
    const p = make();
    expect(await p.getAccess("acme/shop")).toEqual({});
    await p.putAccess("Acme/Shop", { health: "maintainers" });
    expect(await p.getAccess("acme/shop")).toEqual({ health: "maintainers" });
    await p.putAccess("acme/shop", { map: "maintainers" });
    expect(await p.getAccess("acme/shop")).toEqual({ map: "maintainers" });
    expect(await p.getAccess("other/repo")).toEqual({});
  });
  it("stores a scan schedule per repo (case-insensitive), lists them all, and removes with null", async () => {
    const p = make();
    expect(await p.getSchedule("acme/shop")).toBeNull();
    const sc = { cadence: "daily" as const, enabledBy: "ada", enabledAt: 1 };
    await p.putSchedule("Acme/Shop", sc);
    expect(await p.getSchedule("acme/shop")).toEqual(sc);
    await p.putSchedule("acme/other", { ...sc, cadence: "weekly" });
    expect((await p.listSchedules()).map((x) => x.repo).sort()).toEqual(["acme/other", "acme/shop"]);
    await p.putSchedule("acme/shop", null);
    expect(await p.getSchedule("acme/shop")).toBeNull();
    expect((await p.listSchedules()).map((x) => x.repo)).toEqual(["acme/other"]);
  });
  it("stores the domains to test per repo (case-insensitive), replacing the list wholesale", async () => {
    const p = make();
    expect(await p.getDomains("acme/shop")).toEqual([]);
    const d = { domain: "staging.example.com", token: "mc-verify-" + "a".repeat(32), createdAt: 1, verifiedAt: 2, verifiedVia: "dns" as const };
    await p.putDomains("Acme/Shop", [d]);
    expect(await p.getDomains("acme/shop")).toEqual([d]);
    await p.putDomains("acme/shop", [{ ...d, lastCheckAt: 3, lastCheckCount: 7 }, { domain: "b.example.com", token: "t", createdAt: 4 }]);
    expect((await p.getDomains("acme/shop")).map((x) => x.domain)).toEqual(["staging.example.com", "b.example.com"]);
    expect(await p.getDomains("other/repo")).toEqual([]);
  });
  it("stores the agent allow-list per repo (case-insensitive), replacing it wholesale", async () => {
    const p = make();
    expect(await p.getAgentAllowlist("acme/shop")).toEqual([]);
    await p.putAgentAllowlist("Acme/Shop", ["our-internal-bot"]);
    expect(await p.getAgentAllowlist("acme/shop")).toEqual(["our-internal-bot"]);
    await p.putAgentAllowlist("acme/shop", ["a", "b"]);
    expect(await p.getAgentAllowlist("acme/shop")).toEqual(["a", "b"]);
    expect(await p.getAgentAllowlist("other/repo")).toEqual([]);
  });
  it("stores the gate policy per repo (case-insensitive), absent until set", async () => {
    const p = make();
    expect(await p.getGatePolicy("acme/shop")).toBeNull();
    const policy = { enabled: true, minSeverity: "high" as const, crownPath: true, undetectedPrivileged: false };
    await p.putGatePolicy("Acme/Shop", policy);
    expect(await p.getGatePolicy("acme/shop")).toEqual(policy);
    expect(await p.getGatePolicy("other/repo")).toBeNull();
  });
  it("stores a gate override per PR number, and null removes it", async () => {
    const p = make();
    expect(await p.getGateOverrides("acme/shop")).toEqual({});
    const o1 = { sha: "a".repeat(40), approvedBy: "ada", approvedAt: 1 };
    await p.putGateOverride("Acme/Shop", 7, o1);
    expect(await p.getGateOverrides("acme/shop")).toEqual({ "7": o1 });
    const o2 = { sha: "b".repeat(40), approvedBy: "ada", approvedAt: 2 };
    await p.putGateOverride("acme/shop", 9, o2);
    expect(await p.getGateOverrides("acme/shop")).toEqual({ "7": o1, "9": o2 });
    await p.putGateOverride("acme/shop", 7, null);
    expect(await p.getGateOverrides("acme/shop")).toEqual({ "9": o2 });
    expect(await p.getGateOverrides("other/repo")).toEqual({});
  });
  it("keeps the latest contracts per repo (case-insensitive), replaced on each scan", async () => {
    const p = make();
    expect(await p.getContracts("acme/shop")).toBeNull();
    const c1 = { sha: "a1", createdAt: 1, blocks: [], processes: [], problems: [], notes: ["n"] };
    await p.putContracts("Acme/Shop", c1);
    expect(await p.getContracts("acme/shop")).toEqual(c1);
    const c2 = { ...c1, sha: "b2", createdAt: 2, notes: [] };
    await p.putContracts("acme/shop", c2);
    expect(await p.getContracts("ACME/SHOP")).toEqual(c2);
    expect(await p.getContracts("other/repo")).toBeNull();
  });
  it("keeps request hops per repo for a day, ignores repeats, and keeps only the newest when over the cap", async () => {
    const p = make();
    const NOW = 1_800_000_000_000;
    const hop = (i: number, start = NOW - 1000, trace = "a".repeat(32)) => ({ trace, span: i.toString(16).padStart(16, "0"), service: "shop", kind: "server" as const, op: "POST /api/orders", start, dur: 5, error: false });
    expect(await p.getHops("acme/shop", 0)).toEqual([]);
    await p.putHops("Acme/Shop", [hop(1), hop(2, NOW - 500), { ...hop(3), parent: "0000000000000001", error: true }], NOW);
    await p.putHops("acme/shop", [hop(1)], NOW); // the same span sent again
    const got = await p.getHops("ACME/SHOP", 0);
    expect(got.map((h) => h.span).sort()).toEqual(["0000000000000001", "0000000000000002", "0000000000000003"]);
    expect(got.find((h) => h.span.endsWith("3"))).toMatchObject({ parent: "0000000000000001", error: true });
    expect(await p.getHops("acme/shop", NOW - 600)).toHaveLength(1); // the since filter
    expect(await p.getHops("other/repo", 0)).toEqual([]);
    // a day later the old ones are gone
    await p.putHops("acme/shop", [hop(9, NOW + 25 * 3_600_000 - 10)], NOW + 25 * 3_600_000);
    expect((await p.getHops("acme/shop", 0)).map((h) => h.span)).toEqual(["0000000000000009"]);
  });
  it("stores link decisions per workspace repo with who and when, and null removes one", async () => {
    const p = make();
    expect(await p.getLinkDecisions("acme/home")).toEqual({});
    const d1 = { status: "confirmed" as const, label: "Sends orders", by: "ada", at: 1 };
    await p.putLinkDecision("Acme/Home", "shop>vault:http", d1);
    expect(await p.getLinkDecisions("acme/home")).toEqual({ "shop>vault:http": d1 });
    const d2 = { status: "rejected" as const, by: "grace", at: 2 };
    await p.putLinkDecision("acme/home", "a>b:http", d2);
    expect(await p.getLinkDecisions("acme/home")).toEqual({ "shop>vault:http": d1, "a>b:http": d2 });
    await p.putLinkDecision("acme/home", "shop>vault:http", null);
    expect(await p.getLinkDecisions("acme/home")).toEqual({ "a>b:http": d2 });
    expect(await p.getLinkDecisions("other/repo")).toEqual({});
  });
  it("stores overrides per repo (case-insensitive) and replaces them wholesale", async () => {
    const p = make();
    expect(await p.getOverrides("acme/shop")).toEqual({});
    await p.putOverrides("Acme/Shop", { n1: { label: "Checkout", hidden: true } });
    expect(await p.getOverrides("acme/shop")).toEqual({ n1: { label: "Checkout", hidden: true } });
    await p.putOverrides("acme/shop", {});
    expect(await p.getOverrides("acme/shop")).toEqual({});
  });
  it("stores shares, revokes each once, and keeps repos apart", async () => {
    const p = make();
    const s = { id: "abc", hash: "f".repeat(64), createdBy: "nexstaq", createdAt: 1 };
    await p.addShare("acme/shop", s);
    await p.addShare("acme/shop", { ...s, id: "def", label: "for the board" });
    expect((await p.listShares("acme/shop")).map((x) => x.id)).toEqual(["abc", "def"]);
    expect((await p.listShares("acme/shop"))[1].label).toBe("for the board");
    expect(await p.listShares("other/repo")).toEqual([]);
    expect(await p.revokeShare("Acme/Shop", "abc", 99)).toBe(true);
    expect(await p.revokeShare("acme/shop", "abc", 100)).toBe(false); // already revoked
    expect(await p.revokeShare("acme/shop", "nope", 100)).toBe(false);
    expect(await p.revokeShare("other/repo", "def", 100)).toBe(false);
    const after = await p.listShares("acme/shop");
    expect(after[0].revokedAt).toBe(99);
    expect(after[1].revokedAt).toBeUndefined();
  });
  it("stores agent tokens, revokes each once, and keeps repos and shares apart (Z5)", async () => {
    const p = make();
    const t = { id: "abc", hash: "f".repeat(64), createdBy: "nexstaq", createdAt: 1 };
    await p.addAgentToken("acme/shop", t);
    await p.addAgentToken("acme/shop", { ...t, id: "def", label: "CI runner" });
    expect((await p.listAgentTokens("acme/shop")).map((x) => x.id)).toEqual(["abc", "def"]);
    expect((await p.listAgentTokens("acme/shop"))[1].label).toBe("CI runner");
    expect(await p.listAgentTokens("other/repo")).toEqual([]);
    expect(await p.revokeAgentToken("Acme/Shop", "abc", 99)).toBe(true);
    expect(await p.revokeAgentToken("acme/shop", "abc", 100)).toBe(false); // already revoked
    expect(await p.revokeAgentToken("acme/shop", "nope", 100)).toBe(false);
    expect(await p.revokeAgentToken("other/repo", "def", 100)).toBe(false);
    const after = await p.listAgentTokens("acme/shop");
    expect(after[0].revokedAt).toBe(99);
    expect(after[1].revokedAt).toBeUndefined();
    // a share token and an agent token with the same id never collide
    await p.addShare("acme/shop", { id: "abc", hash: "e".repeat(64), createdBy: "nexstaq", createdAt: 1 });
    expect(await p.revokeShare("acme/shop", "abc", 200)).toBe(true);
    expect((await p.listAgentTokens("acme/shop"))[0].revokedAt).toBe(99); // unaffected by the share's own revoke
  });
  it("stores one alert webhook per repo, including its per-series last-alerted state, and null removes it (T2)", async () => {
    const p = make();
    expect(await p.getAlertWebhook("acme/shop")).toBeNull();
    const w = { url: "https://example.com/hook", secret: "s3cr3t", createdBy: "nexstaq", createdAt: 1, lastStates: { "otlp:api": "degraded" as const } };
    await p.putAlertWebhook("acme/shop", w);
    expect(await p.getAlertWebhook("Acme/Shop")).toEqual(w);
    expect(await p.getAlertWebhook("other/repo")).toBeNull();
    const updated = { ...w, lastStates: { "otlp:api": "failing" as const } };
    await p.putAlertWebhook("acme/shop", updated);
    expect(await p.getAlertWebhook("acme/shop")).toEqual(updated);
    await p.putAlertWebhook("acme/shop", null);
    expect(await p.getAlertWebhook("acme/shop")).toBeNull();
  });
  it("stores and filters buckets per repo (case-insensitive)", async () => {
    const p = make();
    await p.putBuckets("Acme/Shop", [b(), b({ ts: NOW - 5000 })]);
    expect(await p.getBuckets("acme/shop", NOW - 60_000)).toHaveLength(1);
    expect(await p.getBuckets("acme/shop", 0)).toHaveLength(2);
    expect(await p.getBuckets("other/repo", 0)).toEqual([]);
  });
  it("stores confirmed mappings per repo", async () => {
    const p = make();
    expect(await p.getMappings("acme/shop")).toEqual({});
    await p.putMappings("Acme/Shop", { "otlp:api": "api" });
    expect(await p.getMappings("acme/shop")).toEqual({ "otlp:api": "api" });
    await p.putMappings("acme/shop", {});
    expect(await p.getMappings("acme/shop")).toEqual({});
  });
  it("stores one snapshot per commit and lists them oldest first", async () => {
    const p = make();
    await p.putSnapshot("acme/shop", { sha: "b".repeat(40), createdAt: 2, graph: fixtureGraph });
    await p.putSnapshot("acme/shop", { sha: SHA, createdAt: 1, committedAt: "2026-01-01T00:00:00Z", graph: fixtureGraph });
    expect((await p.listSnapshots("acme/shop")).map((s) => s.sha)).toEqual([SHA, "b".repeat(40)]);
    expect((await p.getSnapshot("acme/shop", SHA))!.graph.nodes.length).toBe(fixtureGraph.nodes.length);
    expect(await p.getSnapshot("acme/shop", "c".repeat(40))).toBeNull();
  });
  it("keeps a live agent log per repo: increasing seq, cleaned paths, only what is after a given seq, and only the last 30 minutes", async () => {
    const p = make();
    const repo = `acme/live-${Math.random().toString(36).slice(2, 8)}`;
    const t = Date.now();
    const a = await p.appendLive(repo, { session: "s", kind: "tool", tool: "Edit", op: "edit", path: "/abs/leak" }, t);
    const b = await p.appendLive(repo.toUpperCase(), { session: "s", kind: "tool", tool: "Write", op: "write", path: "src/a.ts", label: "x" }, t + 1);
    expect(b.seq).toBeGreaterThan(a.seq);
    expect(a.path).toBeUndefined(); // an absolute path is never kept
    const all = await p.listLive(repo, { now: t + 2 });
    expect(all.map((e) => e.seq)).toEqual([a.seq, b.seq]);
    expect(all[1]).toMatchObject({ path: "src/a.ts", label: "x", ts: t + 1 });
    expect((await p.listLive(repo, { afterSeq: a.seq, now: t + 2 })).map((e) => e.seq)).toEqual([b.seq]);
    expect(await p.listLive(repo, { now: t + 31 * 60_000 })).toEqual([]); // aged out of the 30-minute window
    expect(await p.listLive("other/repo-nothing", { now: t })).toEqual([]);
  });
  it("stores recorded sessions per repo: upserted by id, newest first, capped", async () => {
    const p = make();
    expect(await p.listRecordings("acme/shop")).toEqual([]);
    const rec = (id: string, at: number, n = 1) => ({ id, repo: "acme/shop", startedAt: at, endedAt: at + n, ended: false, events: [] as never[] });
    await p.putRecording("Acme/Shop", rec("s1", 100));
    await p.putRecording("acme/shop", rec("s2", 200));
    await p.putRecording("acme/shop", { ...rec("s1", 100, 5), ended: true });
    const all = await p.listRecordings("acme/shop");
    expect(all.map((r) => r.id)).toEqual(["s2", "s1"]);
    expect(all[1]).toMatchObject({ ended: true, endedAt: 105 });
    expect(await p.listRecordings("other/repo")).toEqual([]);
    for (let i = 0; i < 25; i++) await p.putRecording("acme/shop", rec(`x${i}`, 1000 + i));
    expect((await p.listRecordings("acme/shop")).length).toBe(20);
  });
  it("stores triage events per repo, oldest first, capped at MAX_EVENTS", async () => {
    const p = make();
    expect(await p.getTriageEvents("acme/shop")).toEqual([]);
    const ev = (i: number): TriageEvent => ({ id: `e${i}`, ts: NOW + i, kind: "push", sha: SHA, headline: `event ${i}`, newIds: [], fixedIds: [], affectedNodes: [] });
    await p.putTriageEvent("Acme/Shop", ev(1));
    await p.putTriageEvent("acme/shop", ev(2));
    expect(await p.getTriageEvents("acme/shop")).toEqual([ev(1), ev(2)]);
    expect(await p.getTriageEvents("other/repo")).toEqual([]);
    for (let i = 3; i <= MAX_EVENTS + 5; i++) await p.putTriageEvent("acme/shop", ev(i));
    const all = await p.getTriageEvents("acme/shop");
    expect(all).toHaveLength(MAX_EVENTS);
    expect(all.map((e) => e.id)).toEqual(all.map((e) => e.id).slice().sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))); // still oldest first
    expect(all[0].id).toBe(`e${MAX_EVENTS + 5 - MAX_EVENTS + 1}`); // the oldest MAX_EVENTS - 1 were dropped
  });
  it("stores a run's full audit log, lists metadata only (never the audit array) filtered by time, and keeps repos apart", async () => {
    const p = make();
    const run = (over: Partial<StoredRun> = {}): StoredRun => ({
      runId: "wb_1", repo: "acme/shop", ts: 1000, kind: "whitebox", roeHash: "a".repeat(64),
      window: { notBefore: 900, notAfter: 2000 }, head: "b".repeat(64), audit: [{ seq: 0, ts: 1000, runId: "wb_1", agent: "system", kind: "roe", summary: "s", prevHash: "0".repeat(64), hash: "c".repeat(64) }],
      ...over,
    });
    expect(await p.getRun("acme/shop", "wb_1")).toBeNull();
    await p.putRun(run());
    expect(await p.getRun("Acme/Shop", "wb_1")).toEqual(run());
    expect(await p.getRun("other/repo", "wb_1")).toBeNull();

    await p.putRun(run({ runId: "wb_2", ts: 5000, approvedBy: "ada", approvedAt: 4999 }));
    const listed = await p.listRuns("acme/shop", 0, 10_000);
    expect(listed.map((r) => r.runId)).toEqual(["wb_1", "wb_2"]); // oldest first
    expect(listed.every((r) => !("audit" in r))).toBe(true); // metadata only
    expect(listed[1]).toMatchObject({ approvedBy: "ada", approvedAt: 4999 });
    expect(await p.listRuns("acme/shop", 0, 1000)).toHaveLength(1); // outside the window excluded
    expect(await p.listRuns("other/repo", 0, 10_000)).toEqual([]);
  });
});

let dir = "";
contract("memory", memoryPersist);
contract("file", () => filePersist(path.join(dir || (dir = path.join(tmpdir(), `twin-${process.pid}-${Math.random().toString(36).slice(2)}`)), "x")));
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

describe("file adapter safety", () => {
  it("rejects path-traversal repos and non-sha snapshot names", async () => {
    const d = await mkdtemp(path.join(tmpdir(), "twin-"));
    const p = filePersist(d);
    await expect(p.putBuckets("../../etc/passwd", [b()])).rejects.toThrow();
    await expect(p.putSnapshot("a/b", { sha: "../../x", createdAt: 1, graph: fixtureGraph })).rejects.toThrow();
    expect(await p.getSnapshot("a/b", "../../etc/passwd")).toBeNull();
    await rm(d, { recursive: true, force: true });
  });
});

/**
 * The same contract against real Postgres. Needs TEST_DATABASE_URL (a Neon connection string); skipped otherwise.
 * Every adapter instance gets its own throwaway schema, dropped at the end, so the real tables are never touched.
 */
const PG = process.env.TEST_DATABASE_URL;
const schemas: string[] = [];
const sql: Sql | undefined = PG ? neonSql(PG) : undefined;
const fresh = () => { const s = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; schemas.push(s); return pgPersist(sql!, s); };

describe.skipIf(!PG)("postgres adapter", { timeout: 30_000 }, () => {
  contract("postgres", fresh);

  it("upserts additively, like the memory adapter: sums counts, max latency, newest top issues, no invented fields", async () => {
    const p = fresh();
    await p.putBuckets("a/b", [b({ requests: undefined }), b({ requests: undefined, errors: 2, p95Ms: 90, top: [{ title: "boom", count: 2, url: "https://x" }] })]); // duplicate inside one batch
    await p.putBuckets("a/b", [b({ requests: undefined, errors: 4, p95Ms: 70 })]); // a later batch for the same bucket
    const [got] = await p.getBuckets("a/b", 0);
    expect(got).toMatchObject({ source: "otlp", key: "api", errors: 7, p95Ms: 90, top: [{ title: "boom" }] });
    expect(got.requests).toBeUndefined();
  });
  it("drops buckets past retention on write", async () => {
    const p = fresh();
    await p.putBuckets("a/b", [b({ ts: NOW - 6 * 86_400_000 })]);
    expect(await p.getBuckets("a/b", 0)).toHaveLength(1);
    await p.putBuckets("a/b", [b({ ts: NOW - 8 * 86_400_000 })]); // expired on arrival
    expect(await p.getBuckets("a/b", 0)).toHaveLength(1);
  });
  it("is safe against hostile input: repo names are parameters, shas are validated", async () => {
    const p = fresh();
    await p.putMappings("x/y'; DROP TABLE mappings;--", { a: "b" });
    expect(await p.getMappings("x/y'; DROP TABLE mappings;--")).toEqual({ a: "b" });
    await expect(p.putSnapshot("a/b", { sha: "x; drop", createdAt: 1, graph: fixtureGraph })).rejects.toThrow();
    expect(() => pgPersist(sql!, "bad; drop schema public")).not.toThrow(); // constructing is lazy...
    await expect(pgPersist(sql!, "bad; drop schema public").getMappings("a/b")).rejects.toThrow(/invalid schema/); // ...but it never reaches the database
  });
  afterAll(async () => { for (const s of schemas) await sql!(`DROP SCHEMA IF EXISTS ${s} CASCADE`); });
});
