import { describe, expect, it } from "vitest";
import { shopGraph } from "@/lib/sim/range/fixtures";
import { securityTriage } from "@/lib/security/triage";
import type { Finding, FindingSet } from "@/lib/security/types";
import { renderTriageSummary, upsertCheckRun, upsertPrComment, type TriageReport } from "./checks";

const REPO = "acme/shop";
const f = (id: string, path: string, over: Partial<Finding> = {}): Finding =>
  ({ id, ruleId: "CODE/x", category: "code", severity: "high", title: `Finding ${id}`, path, reason: "REASON-TEXT", fix: "fix", cwe: [], confidence: "high", detail: {}, ...over });

/** builds a real TriageReport the same way incremental.ts would, from a set of "new" findings on the shop graph */
function report(newFindings: Finding[], fixed: string[] = []): TriageReport {
  const set: FindingSet = { repo: REPO, sha: "s1", scannedAt: 1, stats: { files: 1, packages: 1, lockfiles: 1 }, warnings: [], findings: newFindings };
  return { newOrChanged: newFindings, fixed, triage: securityTriage(shopGraph(), set) };
}

/** A fake GitHub keyed by path; records every call. */
function gh(routes: Record<string, { status?: number; body?: unknown }>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push({ method, path: u.pathname + u.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const hit = Object.entries(routes).find(([k]) => u.pathname === k);
    const r = hit?.[1] ?? { status: 404, body: { message: "Not Found" } };
    return Response.json(r.body ?? {}, { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f: fetchFn, calls };
}

describe("renderTriageSummary", () => {
  it("says there is nothing new, with a fixed count when there is one, and always links to Triage", () => {
    expect(renderTriageSummary(REPO, "https://x.test", null)).toMatch(/No new security findings/);
    const s = renderTriageSummary(REPO, "https://x.test", report([], ["old-1"]));
    expect(s).toMatch(/1 finding fixed/);
    expect(s).toContain("https://x.test/triage?repo=acme%2Fshop");
  });
  it("lists a new finding under its attack chain's own plain-English fact", () => {
    const s = renderTriageSummary(REPO, "https://x.test", report([f("n1", "api/src/orders.ts")]));
    expect(s).toMatch(/\d+ new finding/);
    expect(s).toContain("`Finding n1`");
    expect(s).toContain("(high)");
  });
  it("lists a new finding with no attack chain under its own section", () => {
    const s = renderTriageSummary(REPO, "https://x.test", report([f("n1", "nowhere/orphan.ts")]));
    expect(s).toContain("Not on a known attack chain");
    expect(s).toContain("`Finding n1`");
  });
  it("never lets a finding's own title break out of its code span, however it is spelled", () => {
    const s = renderTriageSummary(REPO, "https://x.test", report([f("n1", "nowhere/orphan.ts", { title: "a`b`c" })]));
    expect(s).toContain("`a'b'c`");
  });
  it("ends with the marker, so a later run can find and update this same comment", () => {
    expect(renderTriageSummary(REPO, "https://x.test", report([f("n1", "nowhere/orphan.ts")]))).toMatch(/mission-control-triage: do not edit below this line -->$/);
  });
  it("leads with the blocked notice and its reason when the gate blocked the PR", () => {
    const s = renderTriageSummary(REPO, "https://x.test", report([f("n1", "nowhere/orphan.ts")]), { blocked: true, reason: "REASON-CANARY" });
    expect(s).toMatch(/^🚫 \*\*Blocked by the security gate\*\*: REASON-CANARY/);
  });
  it("leads with who overrode it, not the blocked notice, once overridden", () => {
    const s = renderTriageSummary(REPO, "https://x.test", report([]), { blocked: true, reason: "x", overriddenBy: "alice" });
    expect(s).toMatch(/^✅ The security gate was overridden by @alice\./);
    expect(s).not.toContain("Blocked by the security gate");
  });
});

describe("upsertCheckRun", () => {
  const base = { repo: REPO, sha: "s".repeat(40), appOrigin: "https://x.test" };

  it("does nothing without a token", async () => {
    const { f: fetchFn, calls } = gh({});
    await upsertCheckRun({ ...base, token: undefined, report: null }, fetchFn);
    expect(calls).toEqual([]);
  });
  it("creates a check run when none exists yet for this sha, success when nothing new", async () => {
    const { f: fetchFn, calls } = gh({ [`/repos/${REPO}/commits/${base.sha}/check-runs`]: { body: { check_runs: [] } } });
    await upsertCheckRun({ ...base, token: "tok", report: null }, fetchFn);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toBe(`/repos/${REPO}/check-runs`);
    expect(post?.body).toMatchObject({ head_sha: base.sha, conclusion: "success" });
  });
  it("conclusion is neutral, never a blocking status, when something new was found", async () => {
    const { f: fetchFn, calls } = gh({ [`/repos/${REPO}/commits/${base.sha}/check-runs`]: { body: { check_runs: [] } } });
    await upsertCheckRun({ ...base, token: "tok", report: report([f("n1", "nowhere/orphan.ts")]) }, fetchFn);
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ conclusion: "neutral" });
  });
  it("updates the existing check run in place instead of creating a second one for the same sha", async () => {
    const { f: fetchFn, calls } = gh({ [`/repos/${REPO}/commits/${base.sha}/check-runs`]: { body: { check_runs: [{ id: 42 }] } } });
    await upsertCheckRun({ ...base, token: "tok", report: null }, fetchFn);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.path).toBe(`/repos/${REPO}/check-runs/42`);
  });
  it("conclusion is failure when the gate blocked it and there is no override", async () => {
    const { f: fetchFn, calls } = gh({ [`/repos/${REPO}/commits/${base.sha}/check-runs`]: { body: { check_runs: [] } } });
    await upsertCheckRun({ ...base, token: "tok", report: report([f("n1", "nowhere/orphan.ts")]), gate: { blocked: true, reason: "x" } }, fetchFn);
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ conclusion: "failure" });
  });
  it("an override lifts the block back to the usual conclusion", async () => {
    const { f: fetchFn, calls } = gh({ [`/repos/${REPO}/commits/${base.sha}/check-runs`]: { body: { check_runs: [] } } });
    await upsertCheckRun({ ...base, token: "tok", report: report([f("n1", "nowhere/orphan.ts")]), gate: { blocked: true, reason: "x", overriddenBy: "alice" } }, fetchFn);
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ conclusion: "neutral" });
  });
  it("a non-blocking gate verdict never changes the conclusion", async () => {
    const { f: fetchFn, calls } = gh({ [`/repos/${REPO}/commits/${base.sha}/check-runs`]: { body: { check_runs: [] } } });
    await upsertCheckRun({ ...base, token: "tok", report: null, gate: { blocked: false } }, fetchFn);
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ conclusion: "success" });
  });
});

describe("upsertPrComment", () => {
  const base = { repo: REPO, prNumber: 7, appOrigin: "https://x.test" };
  const commentsPath = `/repos/${REPO}/issues/7/comments`;

  it("does nothing without a token", async () => {
    const { f: fetchFn, calls } = gh({});
    await upsertPrComment({ ...base, token: undefined, report: report([f("n1", "x.ts")]) }, fetchFn);
    expect(calls).toEqual([]);
  });
  it("does nothing when there is nothing new to say, not even listing existing comments", async () => {
    const { f: fetchFn, calls } = gh({});
    await upsertPrComment({ ...base, token: "tok", report: null }, fetchFn);
    await upsertPrComment({ ...base, token: "tok", report: report([]) }, fetchFn);
    expect(calls).toEqual([]);
  });
  it("creates a comment when none of ours exists yet", async () => {
    const { f: fetchFn, calls } = gh({ [commentsPath]: { body: [] } });
    await upsertPrComment({ ...base, token: "tok", report: report([f("n1", "nowhere/orphan.ts")]) }, fetchFn);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toBe(`/repos/${REPO}/issues/7/comments`);
  });
  it("updates its own earlier comment (found by the marker) instead of posting a second one", async () => {
    const { f: fetchFn, calls } = gh({ [commentsPath]: { body: [{ id: 1, body: "unrelated comment" }, { id: 2, body: "earlier report\n<!-- mission-control-triage: do not edit below this line -->" }] } });
    await upsertPrComment({ ...base, token: "tok", report: report([f("n1", "nowhere/orphan.ts")]) }, fetchFn);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.path).toBe(`/repos/${REPO}/issues/comments/2`);
  });
  it("never mistakes an unrelated comment for its own: posts a new one when no marker is present", async () => {
    const { f: fetchFn, calls } = gh({ [commentsPath]: { body: [{ id: 1, body: "unrelated comment" }] } });
    await upsertPrComment({ ...base, token: "tok", report: report([f("n1", "nowhere/orphan.ts")]) }, fetchFn);
    expect(calls.some((c) => c.method === "POST")).toBe(true);
  });
  it("posts even with nothing new, when the gate blocked the PR: that is the thing worth saying", async () => {
    const { f: fetchFn, calls } = gh({ [commentsPath]: { body: [] } });
    await upsertPrComment({ ...base, token: "tok", report: report([]), gate: { blocked: true, reason: "x" } }, fetchFn);
    expect(calls.some((c) => c.method === "POST")).toBe(true);
  });
});
