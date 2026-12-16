import { poke } from "@/lib/github/bus";
import { diffGraphs, EMPTY_GHOST, type Ghost } from "./ghost";
import { analyzeHead, analyzeWorkingTree, headSha, localDirFor } from "./local";
import type { TwinGraph } from "@/lib/graph/types";

/**
 * L1: keeps one baseline map per repo (the working tree as a session began) and, shortly after an agent writes a
 * file, re-analyses the tree and publishes the difference as the repo's ghost. Debounced and single-flight: a burst
 * of edits costs one analysis, and a slow one never stacks up behind itself.
 */
export interface GhostState { ghost: Ghost; version: number; enabled: boolean; error?: string; updatedAt?: number }

const DEBOUNCE_MS = 1_500;
interface Slot { baseline?: TwinGraph; baselineSha?: string | null; state: GhostState; timer?: ReturnType<typeof setTimeout>; running?: boolean; again?: boolean }
const g = globalThis as unknown as { __twinGhost?: Map<string, Slot> };
const slots: Map<string, Slot> = (g.__twinGhost ??= new Map());

const slot = (repo: string): Slot => {
  const key = repo.toLowerCase();
  let s = slots.get(key);
  if (!s) slots.set(key, (s = { state: { ghost: EMPTY_GHOST, version: 0, enabled: localDirFor(key) !== null } }));
  return s;
};

export const ghostState = (repo: string): GhostState => slot(repo).state;
export const localModeEnabled = (repo: string) => localDirFor(repo) !== null;

/**
 * The baseline is what is COMMITTED (git HEAD), re-taken whenever HEAD moves, so a ghost means "in the working tree,
 * not in a commit" and clears itself on commit. Outside a git checkout it falls back to "the tree when the first
 * session started".
 */
async function run(repo: string, s: Slot, mode: "baseline" | "diff") {
  const key = repo.toLowerCase();
  const dir = localDirFor(key);
  if (!dir) return;
  s.running = true;
  try {
    const head = await headSha(dir);
    const current = await analyzeWorkingTree(dir, key);
    if (head) {
      if (!s.baseline || s.baselineSha !== head) { s.baseline = await analyzeHead(dir, key); s.baselineSha = head; }
    } else if (mode === "baseline" || !s.baseline) { s.baseline = current; s.baselineSha = null; }
    s.state = { ...s.state, enabled: true, ghost: diffGraphs(s.baseline, current), error: undefined, version: s.state.version + 1, updatedAt: Date.now() };
  } catch (e) {
    s.state = { ...s.state, enabled: true, error: e instanceof Error ? e.message : "The local analysis failed.", version: s.state.version + 1 };
  } finally {
    s.running = false;
    poke(`live:${key}`);
    if (s.again) { s.again = false; schedule(repo, s, "diff"); }
  }
}

function schedule(repo: string, s: Slot, mode: "baseline" | "diff") {
  if (s.running) { s.again = true; return; }
  clearTimeout(s.timer);
  s.timer = setTimeout(() => void run(repo, s, mode), mode === "baseline" ? 0 : DEBOUNCE_MS);
}

/** A session began: make sure there is a baseline and a current ghost. (With git, the baseline is HEAD and does not depend on sessions.) */
export function noteSessionStart(repo: string, othersActive: boolean) {
  if (!localModeEnabled(repo)) return;
  const s = slot(repo);
  if (!s.baseline || !othersActive) schedule(repo, s, "baseline");
  else schedule(repo, s, "diff");
}

/** The stream just opened (e.g. after a server restart): take a first reading so the map does not wait for the next write. */
export function warm(repo: string) {
  if (!localModeEnabled(repo)) return;
  const s = slot(repo);
  if (!s.baseline && !s.running) schedule(repo, s, "baseline");
}

/** Cheap check, safe to call often (the stream calls it on every poll): has HEAD moved (a commit, a checkout) since the last analysis? */
export async function noteHead(repo: string) {
  const dir = localDirFor(repo);
  if (!dir) return;
  const s = slot(repo);
  if (s.running || !s.baseline) return;
  const head = await headSha(dir);
  if (head && head !== s.baselineSha) schedule(repo, s, "diff");
}

const SHELL_COOLDOWN_MS = 10_000;

/** An agent wrote or edited a file: re-analyse shortly. A shell command may have changed the tree too (npm install, mkdir), but most do not, so those are rate-limited. */
export function noteWrite(repo: string, via: "file" | "shell" = "file") {
  if (!localModeEnabled(repo)) return;
  const s = slot(repo);
  if (via === "shell" && s.baseline && Date.now() - (s.state.updatedAt ?? 0) < SHELL_COOLDOWN_MS) return;
  schedule(repo, s, s.baseline ? "diff" : "baseline");
}

export const resetGhosts = () => { for (const s of slots.values()) clearTimeout(s.timer); slots.clear(); };
