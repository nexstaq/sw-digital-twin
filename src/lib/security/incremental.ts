import { blastRadius } from "@/lib/graph/blast";
import { cloneRepo, makeReader, parseRepo, type RepoRef } from "@/lib/ingest/repo";
import { persist } from "@/lib/persist";
import { byPriority, nodeFor } from "./map";
import { analyzeContext } from "./scan";
import { securityTriage, type SecurityTriage } from "./triage";
import { withHistory } from "./trend";
import type { Finding, FindingSet } from "./types";

export interface DiffFiles { added: string[]; removed: string[]; modified: string[] }

export interface IncrementalResult {
  repo: string;
  sha: string;
  /** every path the diff touched (added, removed or modified), the unit the merge and the blast radius both key on */
  changedFiles: string[];
  /** map node ids for the changed files, plus anything the graph's own edges say depends on them */
  affectedNodes: string[];
  newOrChanged: Finding[];
  fixed: string[];
  set: FindingSet;
  triage: SecurityTriage;
}

/** Our own analyzers never set `detail.source`; every imported or alert finding does (its tool name). Only our own are ever replaced here: an imported report outlives a scan on purpose, same rule `combine()` already follows. */
const isOwnAnalyzer = (f: Finding) => !f.detail.source;
/**
 * Exposure findings (`analyzeExposure`, "accepts writes with no auth check") need the WHOLE repo's file list to rule
 * out a project-wide auth middleware living in a file this diff never touched; the incremental path only ever reads
 * the touched files, so it never calls that analyzer. An existing exposure finding on a touched path must therefore
 * never be replaced here: without re-running it, "fresh has nothing for this path" would misreport it as fixed.
 */
const EXPOSURE_RULE = "CODE/no-auth-seen";
const replaceable = (f: Finding) => isOwnAnalyzer(f) && f.ruleId !== EXPOSURE_RULE;

/**
 * Replaces every REPLACEABLE finding on a touched path with the fresh result for that same path; every other finding
 * (untouched paths, every imported/alert finding regardless of path, and an exposure finding this path can never
 * correctly re-derive) passes through unchanged. The same replace-by-key shape as `mergeImport()`, keyed by path
 * instead of import source.
 */
export function mergeIncremental(existing: Finding[], touched: ReadonlySet<string>, fresh: Finding[]): Finding[] {
  return [...existing.filter((f) => !(replaceable(f) && touched.has(f.path))), ...fresh];
}

export interface IncrementalDeps { clone: (repo: RepoRef, signal?: AbortSignal, token?: string) => Promise<{ dir: string; cleanup: () => Promise<void> }> }
const realDeps: IncrementalDeps = { clone: cloneRepo };

/**
 * Re-analyzes only the files a push or PR touched, instead of the whole repository. Needs a previous scan and a saved map to
 * work from; without either it returns null so the caller falls back to a full scan. Nothing is re-run, re-cited or re-stored
 * for a file the diff did not touch: the merge is a pure replace-by-path, and the blast radius it reports (for display, and
 * for a later scoped simulation re-run) comes from the graph's own edges (`blastRadius()`), never a second traversal.
 */
export async function runIncrementalScan(input: { repo: string; token?: string; sha: string; files: DiffFiles; signal?: AbortSignal; /** false for a PR's speculative branch: computes the same result but never overwrites the repo's stored (main) findings or its trend */ persist?: boolean }, deps: IncrementalDeps = realDeps): Promise<IncrementalResult | null> {
  const touched = new Set([...input.files.added, ...input.files.removed, ...input.files.modified]);
  if (touched.size === 0) return null;

  const store = persist();
  const latest = (await store.listSnapshots(input.repo)).at(-1);
  const graph = latest && (await store.getSnapshot(input.repo, latest.sha))?.graph;
  const previous = await store.getFindings(input.repo);
  if (!graph || !previous) return null;

  let checkout: Awaited<ReturnType<IncrementalDeps["clone"]>> | undefined;
  try {
    checkout = await deps.clone(parseRepo(input.repo), input.signal, input.token);
    const toRead = [...input.files.added, ...input.files.modified];
    const fresh = toRead.length ? await analyzeContext({ repo: input.repo, files: toRead, read: makeReader(checkout.dir) }, { sha: input.sha }) : { findings: [], warnings: [] };

    const beforeIds = new Set(previous.findings.filter((f) => replaceable(f) && touched.has(f.path)).map((f) => f.id));
    const afterIds = new Set(fresh.findings.map((f) => f.id));
    const fixed = [...beforeIds].filter((id) => !afterIds.has(id));
    const newOrChanged = fresh.findings.filter((f) => !beforeIds.has(f.id) || !previous.findings.some((p) => p.id === f.id));

    const merged = mergeIncremental(previous.findings, touched, fresh.findings).sort(byPriority);
    const warnings = [...previous.warnings, ...fresh.warnings.filter((w) => !previous.warnings.includes(w))];
    const draft: FindingSet = { ...previous, sha: input.sha, scannedAt: Date.now(), findings: merged, warnings };
    const doPersist = input.persist ?? true;
    const set = doPersist ? withHistory(draft, previous) : draft;
    if (doPersist) await store.putFindings(input.repo, set);

    const affectedNodes = new Set<string>();
    for (const path of touched) {
      const id = nodeFor(graph, { path });
      if (!id) continue;
      affectedNodes.add(id);
      for (const n of blastRadius(graph.edges, id).nodes) affectedNodes.add(n);
    }

    return { repo: input.repo, sha: input.sha, changedFiles: [...touched], affectedNodes: [...affectedNodes], newOrChanged, fixed, set, triage: securityTriage(graph, set) };
  } finally {
    await checkout?.cleanup();
  }
}
