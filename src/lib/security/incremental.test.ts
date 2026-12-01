import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPersist } from "@/lib/persist/memory";
import type { TwinGraph } from "@/lib/graph/types";
import { edge, finding, node, shopGraph } from "@/lib/sim/range/fixtures";
import { mergeIncremental, runIncrementalScan, type IncrementalDeps } from "./incremental";
import type { Finding, FindingSet } from "./types";

const REPO = "acme/shop";
const SQLI = "app.get('/u', (req) => {\n  db.query(`SELECT * FROM users WHERE id = ${req.query.id}`);\n});\n";

const baseSet = (findings: Finding[]): FindingSet => ({
  repo: REPO, sha: "s0", scannedAt: 1, stats: { files: 2, packages: 1, lockfiles: 1 }, warnings: [], findings,
});

describe("mergeIncremental", () => {
  const own = (id: string, p: string) => finding(id, "CODE/x", "code", p);
  const imported = (id: string, p: string) => ({ ...finding(id, "sarif:tool/x", "code", p), detail: { source: "sarif:tool" } });

  it("replaces an own-analyzer finding on a touched path, leaves one on an untouched path alone", () => {
    const r = mergeIncremental([own("a", "x.ts"), own("b", "y.ts")], new Set(["x.ts"]), [own("a2", "x.ts")]);
    expect(r.map((f) => f.id).sort()).toEqual(["a2", "b"]);
  });
  it("never removes an imported/alert finding, even on a touched path", () => {
    const r = mergeIncremental([imported("i", "x.ts")], new Set(["x.ts"]), []);
    expect(r.map((f) => f.id)).toEqual(["i"]);
  });
  it("a touched path with nothing fresh on it just drops its old own-analyzer findings", () => {
    const r = mergeIncremental([own("a", "x.ts")], new Set(["x.ts"]), []);
    expect(r).toEqual([]);
  });
  it("never drops an existing exposure finding (CODE/no-auth-seen) on a touched path: the incremental pass cannot correctly re-derive it (needs the whole repo's file list to rule out middleware elsewhere), so misreporting it as fixed would be worse than leaving it alone", () => {
    const exposed = finding("e1", "CODE/no-auth-seen", "code", "x.ts");
    const r = mergeIncremental([exposed, own("a", "x.ts")], new Set(["x.ts"]), []);
    expect(r.map((f) => f.id)).toEqual(["e1"]); // the ordinary own-analyzer finding is still dropped; only the exposure one survives
  });
});

describe("runIncrementalScan", () => {
  const g = globalThis as unknown as { __twinPersist?: unknown };
  let dir: string;
  let deps: IncrementalDeps;

  beforeEach(async () => {
    g.__twinPersist = memoryPersist();
    dir = await mktmp();
    deps = { clone: vi.fn(async () => ({ dir, cleanup: async () => undefined })) };
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function mktmp() { const d = await mkdtemp(path.join(tmpdir(), "twin-incr-")); return d; }
  async function put(rel: string, body: string) { await mkdir(path.dirname(path.join(dir, rel)), { recursive: true }); await writeFile(path.join(dir, rel), body); }

  it("returns null without a previous scan or a saved map: the caller should fall back to a full scan", async () => {
    expect(await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["api/src/orders.ts"] } }, deps)).toBeNull();
  });

  it("returns null when nothing changed", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph: shopGraph() });
    await store.putFindings(REPO, baseSet([]));
    expect(await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: [] } }, deps)).toBeNull();
  });

  it("re-analyzes only the touched file: a new finding appears, an untouched file's finding survives untouched", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    const untouched = finding("stale-admin", "CODE/no-auth-seen", "code", "api/src/admin.ts", { severity: "low" });
    await store.putFindings(REPO, baseSet([untouched]));
    await put("api/src/orders.ts", SQLI);

    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["api/src/orders.ts"] } }, deps);
    expect(r).not.toBeNull();
    expect(r!.newOrChanged.map((f) => f.ruleId)).toContain("CODE/sql-injection");
    expect(r!.set.findings.find((f) => f.id === "stale-admin")).toEqual(untouched); // byte-identical: never re-touched
    expect(r!.set.findings.some((f) => f.ruleId === "CODE/sql-injection")).toBe(true);
    expect(deps.clone).toHaveBeenCalledTimes(1);

    const stored = await store.getFindings(REPO);
    expect(stored).toEqual(r!.set);
    expect(r!.affectedNodes.length).toBeGreaterThan(0);
    expect(r!.triage).toBeDefined();
  });

  it("replaces a stale finding that was on the touched file with the fresh result, and reports it as fixed if it is gone", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    const stale = finding("stale-orders", "CODE/weak-hash", "code", "api/src/orders.ts", { severity: "low" });
    await store.putFindings(REPO, baseSet([stale]));
    await put("api/src/orders.ts", "const safe = 1;\n"); // the weak-hash pattern is gone in the new version

    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["api/src/orders.ts"] } }, deps);
    expect(r!.fixed).toContain("stale-orders");
    expect(r!.set.findings.find((f) => f.id === "stale-orders")).toBeUndefined();
  });

  it("leaves an existing exposure finding on a touched path alone, never dropping it or counting it as fixed", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    const exposed = finding("exposed-1", "CODE/no-auth-seen", "code", "api/src/admin.ts", { severity: "low" });
    await store.putFindings(REPO, baseSet([exposed]));
    await put("api/src/admin.ts", "const safe = 1;\n"); // no code-pattern finding here either way: only exposure spoke for this route

    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["api/src/admin.ts"] } }, deps);
    expect(r!.fixed).not.toContain("exposed-1");
    expect(r!.set.findings.find((f) => f.id === "exposed-1")).toEqual(exposed);
  });

  it("a removed file's findings are cleared without reading it", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    const gone = finding("gone", "CODE/weak-hash", "code", "api/src/orders.ts", { severity: "low" });
    await store.putFindings(REPO, baseSet([gone]));

    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: ["api/src/orders.ts"], modified: [] } }, deps);
    expect(r!.fixed).toContain("gone");
    expect(r!.set.findings).toEqual([]);
  });

  it("keeps an imported report's finding on a touched path: an import outlives a scan on purpose", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    const imported = { ...finding("imp", "sarif:semgrep/x", "code", "api/src/orders.ts"), detail: { source: "sarif:semgrep" } };
    await store.putFindings(REPO, baseSet([imported]));
    await put("api/src/orders.ts", "const safe = 1;\n");

    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["api/src/orders.ts"] } }, deps);
    expect(r!.set.findings.find((f) => f.id === "imp")).toBeDefined();
    expect(r!.fixed).not.toContain("imp");
  });

  it("reports the blast radius, not just the literally touched node: a caller that depends on the touched node is affected too", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph: TwinGraph = { repo: REPO, deploys: [], nodes: [node("A", 1, "service", "A", undefined, "a.ts"), node("B", 1, "service", "B", undefined, "b.ts")], edges: [edge("e1", "A", "B", "calls")] };
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    await store.putFindings(REPO, baseSet([]));
    await put("b.ts", "const x = 1;\n");
    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["b.ts"] } }, deps);
    expect(r!.affectedNodes).toEqual(expect.arrayContaining(["B", "A"])); // A calls B, so A is impacted if B's behaviour changed
  });

  it("never analyzes a removed file, even if stale content for it still sits in the checkout", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph: shopGraph() });
    await store.putFindings(REPO, baseSet([]));
    await put("api/src/orders.ts", SQLI); // present in the checkout, but the diff says this path was removed
    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: ["api/src/orders.ts"], modified: [] } }, deps);
    expect(r!.set.findings.some((f) => f.ruleId === "CODE/sql-injection")).toBe(false);
  });

  it("persist: false computes the same result but never overwrites the stored findings or its trend", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    const baseline = baseSet([]);
    await store.putFindings(REPO, baseline);
    await put("api/src/orders.ts", SQLI);

    const r = await runIncrementalScan({ repo: REPO, sha: "pr-sha", files: { added: [], removed: [], modified: ["api/src/orders.ts"] }, persist: false }, deps);
    expect(r!.newOrChanged.map((f) => f.ruleId)).toContain("CODE/sql-injection"); // the result is computed as normal
    expect(r!.set.trend).toBeUndefined(); // no trend/delta: this never happened as far as the store is concerned

    const stored = await store.getFindings(REPO);
    expect(stored).toEqual(baseline); // the canonical (main) findings are untouched
  });

  it("computes a trend point and delta the same way a full scan does", async () => {
    const store = memoryPersist();
    (globalThis as unknown as { __twinPersist?: unknown }).__twinPersist = store;
    const graph = shopGraph();
    await store.putSnapshot(REPO, { sha: "s0", createdAt: 1, graph });
    await store.putFindings(REPO, baseSet([]));
    await put("api/src/orders.ts", SQLI);
    const r = await runIncrementalScan({ repo: REPO, sha: "s1", files: { added: [], removed: [], modified: ["api/src/orders.ts"] } }, deps);
    expect(r!.set.trend?.length).toBeGreaterThan(0);
    expect(r!.set.delta?.newIds.length).toBeGreaterThan(0);
  });
});
