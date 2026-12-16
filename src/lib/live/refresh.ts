import { poke } from "@/lib/github/bus";
import { diffGraphs, EMPTY_GHOST, type Ghost } from "./ghost";
import { analyzeLocal, localDirFor } from "./local";
import type { TwinGraph } from "@/lib/graph/types";

/**
 * L1: keeps one baseline map per repo (the working tree as a session began) and, shortly after an agent writes a
 * file, re-analyses the tree and publishes the difference as the repo's ghost. Debounced and single-flight: a burst
 * of edits costs one analysis, and a slow one never stacks up behind itself.
 */
export interface GhostState { ghost: Ghost; version: number; enabled: boolean; error?: string; updatedAt?: number }

const DEBOUNCE_MS = 1_500;
interface Slot { baseline?: TwinGraph; state: GhostState; timer?: ReturnType<typeof setTimeout>; running?: boolean; again?: boolean }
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

async function run(repo: string, s: Slot, mode: "baseline" | "diff") {
  const key = repo.toLowerCase();
  const dir = localDirFor(key);
  if (!dir) return;
  s.running = true;
  try {
    const graph = await analyzeLocal(dir, key);
    if (mode === "baseline" || !s.baseline) { s.baseline = graph; s.state = { ...s.state, enabled: true, ghost: EMPTY_GHOST, error: undefined, version: s.state.version + 1, updatedAt: Date.now() }; }
    else s.state = { ...s.state, enabled: true, ghost: diffGraphs(s.baseline, graph), error: undefined, version: s.state.version + 1, updatedAt: Date.now() };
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

/** A session began: take the baseline now, before it has changed anything. Only when no other session is mid-flight, so a second window cannot erase the first one's ghosts. */
export function noteSessionStart(repo: string, othersActive: boolean) {
  if (!localModeEnabled(repo)) return;
  const s = slot(repo);
  if (!s.baseline || !othersActive) schedule(repo, s, "baseline");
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
