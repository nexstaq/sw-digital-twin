import { describe, expect, it } from "vitest";
import { appendEntry, type AuditEntry, type StoredRun } from "@/lib/sim/audit";
import { renderComplianceHtml } from "./compliance";
import type { Finding, FindingSet } from "./types";

const REPO = "acme/shop";

/** A real, two-entry, genuinely hash-chained log, the same way startRun() would build one. */
function realAudit(runId: string): AuditEntry[] {
  const e1 = appendEntry(undefined, { ts: 1000, runId, agent: "system", kind: "roe", summary: "roe abc123" });
  const e2 = appendEntry(e1, { ts: 1500, runId, agent: "system", kind: "end", summary: "stop=finished" });
  return [e1, e2];
}

function run(over: Partial<StoredRun> = {}): StoredRun {
  const audit = over.audit ?? realAudit(over.runId ?? "wb_1");
  return {
    runId: "wb_1", repo: REPO, ts: 1000, kind: "whitebox", roeHash: "a".repeat(64),
    window: { notBefore: 900, notAfter: 2000 }, head: audit.at(-1)!.hash, audit,
    ...over,
  };
}

const finding = (id: string, runId: string, verdict: string): Finding =>
  ({ id, ruleId: "CODE/x", category: "code", severity: "high", title: "t", path: "x.ts", reason: "r", fix: "f", cwe: [], confidence: "high", detail: {}, simulation: { runId, verdict, confidence: "high", summary: "s", reaches: [], steps: [], source: { read: false }, head: "h", verifiedAt: 1 } } as unknown as Finding);

const findingSet = (findings: Finding[]): FindingSet => ({ repo: REPO, sha: "a".repeat(40), scannedAt: 1, stats: { files: 1, packages: 1, lockfiles: 1 }, warnings: [], findings });

describe("renderComplianceHtml", () => {
  it("says no runs happened in the period, rather than silently presenting an empty summary as a clean one", () => {
    const html = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [], set: null });
    expect(html).toMatch(/No authorised run.*happened in this period/);
    expect(html).not.toMatch(/audit chains verify cleanly/);
  });

  it("re-verifies a genuine chain and reports it as verified, citing its own head", () => {
    const r = run();
    const html = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [r], set: null });
    expect(html).toMatch(/1 of 1 audit chains verify cleanly/);
    expect(html).toContain(r.head.slice(0, 16));
    expect(html).not.toContain("NOT VERIFIED");
  });

  it("detects a tampered entry: the chain is re-verified, never just trusted because it is in storage", () => {
    const r = run();
    const tampered = { ...r, audit: [{ ...r.audit[0], summary: "an attacker edited this line" }, r.audit[1]] };
    const html = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [tampered], set: null });
    expect(html).toContain("NOT VERIFIED");
    expect(html).toMatch(/0 of 1 audit chains verify cleanly/);
  });

  it("detects a truncated log (a later entry missing) via the recorded head, not just a re-hash of what remains", () => {
    const r = run();
    const truncated = { ...r, audit: [r.audit[0]] }; // the "end" entry was dropped; head still claims the full chain
    const html = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [truncated], set: null });
    expect(html).toContain("NOT VERIFIED");
  });

  it("states who approved a run, or that none was needed for a range-only one", () => {
    const rangeOnly = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [run()], set: null });
    expect(rangeOnly).toMatch(/none needed.*simulated copy/);
    const authorised = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [run({ approvedBy: "alice", approvedAt: 950 })], set: null });
    expect(authorised).toMatch(/Approved by:.*alice/);
  });

  it("reports what a run currently backs, by verdict, from the repo's own findings - and says so when nothing is open anymore", () => {
    const withFindings = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [run()], set: findingSet([finding("f1", "wb_1", "confirmed"), finding("f2", "wb_1", "confirmed"), finding("f3", "other_run", "confirmed")]) });
    expect(withFindings).toMatch(/currently backs 2 findings \(2 confirmed\)/);
    const nothingLeft = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [run()], set: findingSet([]) });
    expect(nothingLeft).toMatch(/backs no finding still open/);
  });

  it("never includes a finding's own text (title, path, reason) - only ids and counts", () => {
    const html = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [run()], set: findingSet([{ ...finding("f1", "wb_1", "confirmed"), title: "TITLE-CANARY", path: "secret/path.ts", reason: "REASON-CANARY" }]) });
    expect(html).not.toContain("TITLE-CANARY");
    expect(html).not.toContain("REASON-CANARY");
    expect(html).not.toContain("secret/path.ts");
  });

  it("escapes a hostile repo name or run id rather than injecting it as markup", () => {
    const html = renderComplianceHtml({ repo: "<img onerror=alert(1)>", from: 0, to: 10_000, runs: [run({ runId: "<script>x</script>" })], set: null });
    expect(html).not.toContain("<img onerror");
    expect(html).not.toContain("<script>x</script>");
  });

  it("names which run broke the chain, and still renders the whole report rather than failing closed on one bad entry", () => {
    const good = run({ runId: "wb_good" });
    const bad = run({ runId: "wb_bad", audit: [{ ...realAudit("wb_bad")[0], summary: "tampered" }, realAudit("wb_bad")[1]] });
    const html = renderComplianceHtml({ repo: REPO, from: 0, to: 10_000, runs: [good, bad], set: null });
    expect(html).toMatch(/1 of 2 audit chains verify cleanly/);
    expect(html.match(/NOT VERIFIED/g)).toHaveLength(1);
  });
});
