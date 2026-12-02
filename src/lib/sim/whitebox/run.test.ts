import { describe, expect, it, vi } from "vitest";
import type { FindingSet } from "@/lib/security/types";
import { verifyChain } from "@/lib/sim/audit";
import { diskExcerpt } from "./helpers";
import { accessGraph, reported, shopFindings } from "../range/fixtures";
import { patchFor, simulateAndStore, type SimDeps } from "./run";
import { fixtureWorld, SHA } from "./world";

const NOW = 1_800_000_000_000;

async function rig(over: { findings?: FindingSet | null; snapshotSha?: string | null } = {}) {
  const { graph, set } = await fixtureWorld();
  let stored: FindingSet | null = over.findings === undefined ? set : over.findings;
  const put = vi.fn(async (_r: string, s: FindingSet) => { stored = s; });
  const read = vi.fn(async (...a: [string, string, string, number | undefined, string | undefined]) => diskExcerpt({ path: a[2], line: a[3] } as never));
  const putRun = vi.fn(async (run: Parameters<NonNullable<SimDeps["store"]>["putRun"]>[0]) => void run);
  const snapSha = over.snapshotSha === undefined ? SHA : over.snapshotSha;
  const deps: SimDeps = {
    store: {
      getFindings: async () => stored, putFindings: put,
      listSnapshots: async () => (snapSha ? [{ sha: snapSha, createdAt: 1 }] : []),
      getSnapshot: async () => (snapSha ? { sha: snapSha, createdAt: 1, graph } : null),
      putRun,
    },
    excerpt: read as never, now: () => NOW,
  };
  return { deps, put, read, putRun, stored: () => stored, set };
}

describe("verify by simulation, for one repository", () => {
  it("needs a scan and a map first, and says which is missing", async () => {
    expect(await simulateAndStore("acme/shop", "t", { source: false, deps: (await rig({ findings: null })).deps })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/scan first/) });
    expect(await simulateAndStore("acme/shop", "t", { source: false, deps: (await rig({ snapshotSha: null })).deps })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/Map the repository first/) });
  });

  it("stores the verdicts on the findings and when it ran, and changes nothing else about them", async () => {
    const r = await rig();
    const out = await simulateAndStore("acme/shop", "t", { source: false, deps: r.deps });
    expect(out.ok).toBe(true);
    expect(r.put).toHaveBeenCalledTimes(1);
    const saved = r.stored()!;
    expect(saved.simulated).toMatchObject({ at: NOW, sourceRead: false });
    expect(saved.findings.filter((f) => f.simulation).length).toBeGreaterThan(0);
    // the blue observer adds genuinely new findings (detection gaps); every PRE-EXISTING finding is untouched otherwise
    for (const f of saved.findings.filter((f) => f.category !== "detection-gap")) { const { simulation: _s, ...rest } = f; const before = r.set.findings.find((o) => o.id === f.id)!; expect(rest).toEqual(before); } // eslint-disable-line @typescript-eslint/no-unused-vars
    expect(saved.findings.filter((f) => f.category === "detection-gap").length).toBeGreaterThan(0);
  });

  it("does not read a line of source unless asked, and then only for the findings it exercises, with the caller's token", async () => {
    const off = await rig();
    await simulateAndStore("acme/shop", "tok", { source: false, deps: off.deps });
    expect(off.read).not.toHaveBeenCalled();
    expect(off.stored()!.simulated!.sourceRead).toBe(false);

    const on = await rig();
    await simulateAndStore("acme/shop", "tok", { source: true, deps: on.deps });
    expect(on.stored()!.simulated!.sourceRead).toBe(true);
    const paths = new Set(on.read.mock.calls.map((c) => c[2]));
    expect(paths).toEqual(new Set(["app/api/orders/route.ts", "app/api/files/route.ts", "app/api/invoices/route.ts", "app/api/admin/reset/route.ts"]));
    expect(on.read.mock.calls.every((c) => c[1] === SHA && c[4] === "tok")).toBe(true);
  });

  it("stores no source: not a line of the code, and no diff", async () => {
    const r = await rig();
    await simulateAndStore("acme/shop", "t", { source: true, deps: r.deps });
    const json = JSON.stringify(r.stored()!.findings.map((f) => f.simulation)) + JSON.stringify(r.stored()!.simulated);
    for (const code of ["readFile(", "db.query", "SELECT * FROM invoices", "/srv/exports", "UPDATE orders", "--- a/"]) expect(json, code).not.toContain(code);
  });

  it("says when the map and the scan are from different commits", async () => {
    const r = await rig({ snapshotSha: "a".repeat(40) });
    await simulateAndStore("acme/shop", "t", { source: false, deps: r.deps });
    expect(r.stored()!.simulated!.notes[0]).toMatch(/different commits/);
  });

  it("running it again replaces the earlier verdicts rather than piling them up", async () => {
    const r = await rig();
    await simulateAndStore("acme/shop", "t", { source: false, deps: r.deps });
    const first = r.stored()!.findings.filter((f) => f.simulation).length;
    await simulateAndStore("acme/shop", "t", { source: true, deps: r.deps });
    expect(r.stored()!.findings.filter((f) => f.simulation).length).toBe(first);
    expect(r.stored()!.findings.find((f) => f.path === "app/api/invoices/route.ts" && f.ruleId === "CODE/sql-injection")!.simulation!.verdict).toBe("mitigated");
  });

  it("stores each agent's own audit log past the run (B19), independently verifiable, range-only so none needs approval", async () => {
    const r = await rig();
    const out = await simulateAndStore("acme/shop", "t", { source: false, deps: r.deps });
    expect(out.ok).toBe(true);
    const kinds = r.putRun.mock.calls.map((c) => c[0].kind).sort();
    expect(kinds).toEqual(["graybox", "redteam", "whitebox"]); // all three ran for this fixture
    for (const [run] of r.putRun.mock.calls) {
      expect(run.repo).toBe("acme/shop");
      expect(run.approvedBy).toBeUndefined(); // range-only: no human approval needed, by construction
      expect(run.audit.length).toBeGreaterThan(0);
      expect(verifyChain(run.audit, { expectedHead: run.head })).toMatchObject({ ok: true });
      expect(run.window.notAfter).toBeGreaterThan(run.window.notBefore);
    }
  });

  it("derives the window from the run's own first audit entry, not from whatever time it happens to be when storing", async () => {
    const r = await rig();
    let calls = 0;
    r.deps.now = () => NOW + (calls++) * 10_000; // drifts forward on every call, so "now at store time" would disagree with "now when the run started"
    await simulateAndStore("acme/shop", "t", { source: false, deps: r.deps });
    for (const [run] of r.putRun.mock.calls) expect(run.window.notBefore).toBe(run.audit[0].ts - 60_000);
  });
});

describe("the patch, made again on request", () => {
  const withRun = async () => { const r = await rig(); await simulateAndStore("acme/shop", "t", { source: true, deps: r.deps }); r.put.mockClear(); return r; };
  const id = (r: Awaited<ReturnType<typeof rig>>, rule: string, file: string) => r.stored()!.findings.find((f) => f.ruleId === rule && f.path === file)!.id;

  it("returns the diff for a finding the simulation proposed one for, and stores nothing", async () => {
    const r = await withRun();
    const out = await patchFor("acme/shop", id(r, "CODE/path-traversal", "app/api/files/route.ts"), "t", { deps: r.deps });
    expect(out).toMatchObject({ ok: true, kind: "confine-path", retest: "rejected", diff: expect.stringContaining("path.basename(") });
    expect(r.put).not.toHaveBeenCalled();
  });
  it("is only available if the simulation was allowed to read source", async () => {
    const r = await rig();
    await simulateAndStore("acme/shop", "t", { source: false, deps: r.deps });
    expect(await patchFor("acme/shop", id(r, "CODE/path-traversal", "app/api/files/route.ts"), "t", { deps: r.deps })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/read source/) });
  });
  it("says so for a finding with no patch, an unknown finding, and a file it cannot read now", async () => {
    const r = await withRun();
    expect(await patchFor("acme/shop", id(r, "CODE/sql-injection", "app/api/invoices/route.ts"), "t", { deps: r.deps })).toMatchObject({ ok: false, status: 404, error: expect.stringMatching(/No patch/) });
    expect(await patchFor("acme/shop", "nope", "t", { deps: r.deps })).toMatchObject({ ok: false, status: 404 });
    const unreadable: SimDeps = { ...r.deps, excerpt: (async () => null) as never };
    expect(await patchFor("acme/shop", id(r, "CODE/path-traversal", "app/api/files/route.ts"), "t", { deps: unreadable })).toMatchObject({ ok: false, status: 404, error: expect.stringMatching(/Could not read/) });
  });
  it("is made again from the file as it is now: if the code changed, the diff changes", async () => {
    const r = await withRun();
    const changed: SimDeps = { ...r.deps, excerpt: (async (_a: string, _b: string, path: string, line: number) => ({ path, startLine: line, lines: ["  return readFile(somethingElse);"] })) as never };
    expect(await patchFor("acme/shop", id(r, "CODE/path-traversal", "app/api/files/route.ts"), "t", { deps: changed })).toMatchObject({ ok: false, status: 404, error: expect.stringMatching(/could not be made again/) });
  });
});

describe("the white-box, gray-box and red-team agents together", () => {
  const ACCESS = [reported("f_idor", "CWE-639", "api/src/order.ts"), reported("f_authz", "CWE-862", "api/src/admin-stats.ts"), reported("f_rate", "CWE-307", "api/src/login.ts")];
  async function both(over: Partial<SimDeps> = {}) {
    const s = shopFindings();
    const set: FindingSet = { ...s, findings: [...s.findings, ...ACCESS] };
    let stored: FindingSet | null = set;
    const deps: SimDeps = {
      store: { getFindings: async () => stored, putFindings: async (_r, x) => { stored = x; }, listSnapshots: async () => [{ sha: s.sha, createdAt: 1 }], getSnapshot: async () => ({ sha: s.sha, createdAt: 1, graph: accessGraph() }), putRun: async () => undefined },
      excerpt: (async () => null) as never, now: () => NOW, ...over,
    };
    const out = await simulateAndStore("acme/shop", "t", { source: false, deps });
    return { out, stored: () => stored!, set, deps };
  }

  it("one action gives verdicts from both: injection and open-route findings from the white-box agent, access-control ones from the gray-box agent", async () => {
    const x = await both();
    const by = (id: string) => x.stored().findings.find((f) => f.id === id)!.simulation;
    expect(by("f1")).toMatchObject({ by: "whitebox", verdict: "confirmed" });          // the SQL injection
    expect(by("f_idor")).toMatchObject({ by: "graybox", verdict: "confirmed" });
    expect(by("f_authz")).toMatchObject({ by: "graybox", verdict: "confirmed" });
    expect(by("f_rate")).toMatchObject({ by: "graybox", verdict: "confirmed" });       // the reported file holds the login route, so the burst test applies
  });
  it("each agent's run keeps its own audit log head, so each log can be checked", async () => {
    const x = await both();
    const sim = x.stored().simulated!;
    expect(sim.head).toMatch(/^[0-9a-f]{64}$/);
    expect(sim.graybox!.head).toMatch(/^[0-9a-f]{64}$/);
    expect(sim.graybox!.head).not.toBe(sim.head);
    expect(sim.graybox!.runId).toMatch(/^gb_/);
    expect(sim.runId).toMatch(/^wb_/);
  });
  it("where both speak about one finding, the white-box verdict stands", async () => {
    const x = await both();
    const noAuth = x.stored().findings.find((f) => f.id === "f2")!.simulation!; // the open write route: both agents test it
    expect(noAuth.by).toBe("whitebox");
  });
  it("if the gray-box agent fails, the white-box results are still stored, and the failure is said", async () => {
    const x = await both({ graybox: (async () => { throw new Error("boom"); }) as never });
    expect(x.out.ok).toBe(true);
    expect(x.stored().findings.find((f) => f.id === "f1")!.simulation).toMatchObject({ by: "whitebox", verdict: "confirmed" });
    expect(x.stored().findings.find((f) => f.id === "f_idor")!.simulation).toBeUndefined();
    expect(x.stored().simulated!.notes.join(" ")).toMatch(/access-control tests could not run/);
    expect(x.stored().simulated!.graybox).toBeUndefined();
  });
  it("the counts add up across all three agents", async () => {
    const x = await both();
    const verdicts = x.stored().findings.map((f) => f.simulation?.verdict).filter(Boolean);
    const total = Object.values(x.stored().simulated!.counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(verdicts.length);
  });

  it("the red-team agent gives a verdict the other two never would: a pipeline an outsider could trigger", async () => {
    const x = await both(); // shopFindings() already seeds f6, GHA/pwn-request, which neither white- nor gray-box exercises
    expect(x.stored().findings.find((f) => f.id === "f6")!.simulation).toMatchObject({ by: "redteam", verdict: "confirmed" });
  });
  it("its own run keeps its own audit log head, distinct from the other two", async () => {
    const x = await both();
    const sim = x.stored().simulated!;
    expect(sim.redteam!.head).toMatch(/^[0-9a-f]{64}$/);
    expect(sim.redteam!.runId).toMatch(/^rt_/);
    expect(new Set([sim.head, sim.graybox!.head, sim.redteam!.head]).size).toBe(3);
  });
  it("if it fails, the other two results are still stored, and the failure is said", async () => {
    const x = await both({ redteam: (async () => { throw new Error("boom"); }) as never });
    expect(x.out.ok).toBe(true);
    expect(x.stored().findings.find((f) => f.id === "f1")!.simulation).toMatchObject({ by: "whitebox" });
    expect(x.stored().findings.find((f) => f.id === "f6")!.simulation).toBeUndefined();
    expect(x.stored().simulated!.notes.join(" ")).toMatch(/reachability check could not run/);
    expect(x.stored().simulated!.redteam).toBeUndefined();
  });
  it("where it overlaps with gray-box (an access-control weakness also seeded on an unauthenticated route), the credentialed agent's verdict stands", async () => {
    const x = await both();
    // f2 (the open admin route) is reachable anonymously by both the white-box baseline and the red-team agent; white-box wins
    expect(x.stored().findings.find((f) => f.id === "f2")!.simulation!.by).toBe("whitebox");
  });

  it("the blue observer adds its own findings (not a verdict on an existing one) for what the health engine would miss", async () => {
    const x = await both();
    const gaps = x.stored().findings.filter((f) => f.category === "detection-gap");
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((f) => f.ruleId === "BLUE/not-detected" && f.detail.source === "blue-team")).toBe(true);
  });
  it("keeps the full coverage (detected rows too, not only the misses that also became findings) for a replay to show", async () => {
    const x = await both();
    const blue = x.stored().simulated!.blue!;
    expect(blue).toMatchObject({ tried: expect.any(Number), detected: expect.any(Number), missed: expect.any(Number) });
    expect(blue.coverage.length).toBe(blue.tried);
    expect(blue.coverage.filter((c) => c.outcome === "missed").length).toBe(blue.missed);
    for (const c of blue.coverage) expect(c).not.toHaveProperty("proof"); // nothing from the range's internals, just what a replay needs
  });
  it("if it fails, the other three results are still stored, and the failure is said", async () => {
    const x = await both({ blue: () => { throw new Error("boom"); } });
    expect(x.out.ok).toBe(true);
    expect(x.stored().findings.find((f) => f.id === "f1")!.simulation).toMatchObject({ by: "whitebox" });
    expect(x.stored().findings.some((f) => f.category === "detection-gap")).toBe(false);
    expect(x.stored().simulated!.notes.join(" ")).toMatch(/detection-coverage check could not run/);
  });
  it("running it again replaces last time's detection-gap findings rather than piling them up", async () => {
    const x = await both();
    const first = x.stored().findings.filter((f) => f.category === "detection-gap").map((f) => f.id).sort();
    await simulateAndStore("acme/shop", "t", { source: false, deps: x.deps });
    const second = x.stored().findings.filter((f) => f.category === "detection-gap").map((f) => f.id).sort();
    expect(second).toEqual(first);
  });
});
