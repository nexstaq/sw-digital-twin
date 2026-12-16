import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import path from "node:path";
import { analyzeDirectory } from "@/lib/ingest/pipeline";
import { gitHead, MAX_FILE_BYTES } from "@/lib/ingest/repo";
import type { TwinGraph } from "@/lib/graph/types";

/**
 * L1 "local mode": the app reads a working tree on THIS machine to see what an agent has added, without anything
 * leaving it. Configured by `TWIN_LOCAL_REPO=owner/name=/absolute/path`. Off by default, and refused outright on a
 * deployed server (Vercel or NODE_ENV=production): a hosted instance must never read its own filesystem on request.
 */
export function localDirFor(repo: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.VERCEL || env.NODE_ENV === "production") return null;
  const raw = env.TWIN_LOCAL_REPO;
  if (!raw) return null;
  const i = raw.indexOf("=");
  if (i < 1) return null;
  const name = raw.slice(0, i).trim().toLowerCase();
  const dir = raw.slice(i + 1).trim();
  if (name !== repo.toLowerCase() || !path.isAbsolute(dir)) return null;
  return path.resolve(dir);
}

export async function isDirectory(dir: string): Promise<boolean> {
  try { return (await stat(dir)).isDirectory(); } catch { return false; }
}

/** The deterministic map of a working tree: the same detectors as a scan, no clone, no AI call, no network. */
export async function analyzeLocal(dir: string, label: string, signal?: AbortSignal): Promise<TwinGraph> {
  for await (const ev of analyzeDirectory(dir, label, Date.now(), signal, { narrate: async (g) => ({ graph: g, source: "rules" }) })) {
    if (ev.type === "done") return ev.graph;
    if (ev.type === "error") throw new Error(ev.message);
  }
  throw new Error("The local analysis ended without a result.");
}

const exec = promisify(execFile);

/** The commit the working tree sits on, or null when it is not a git checkout. */
export async function headSha(dir: string): Promise<string | null> { return (await gitHead(dir))?.sha ?? null; }

/**
 * The map of what is COMMITTED: HEAD exported to a temp folder and analysed there. This is the baseline, so a ghost
 * means exactly "in the working tree, not in a commit": it survives a server restart and clears itself on commit.
 * Paths reach the shell as positional arguments, never spliced into the command.
 */
export async function analyzeHead(dir: string, label: string, signal?: AbortSignal): Promise<TwinGraph> {
  const tmp = await mkdtemp(path.join(tmpdir(), "twin-head-"));
  try {
    await exec("sh", ["-c", 'git -C "$1" archive --format=tar HEAD | tar -x -C "$2"', "_", dir, tmp], { timeout: 60_000, maxBuffer: 1024 * 1024 });
    return await analyzeLocal(tmp, label, signal);
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

/**
 * The map of the working tree as git sees it: tracked files plus new files that are not ignored. Without this the
 * analysis would walk build output and caches (`.next`, `.next-e2e`, test results), which HEAD does not contain, and
 * every one of them would read as "new". The files are copied to a temp folder so the analyser itself stays untouched.
 * Not a git checkout: analyse the folder as it is.
 */
export async function analyzeWorkingTree(dir: string, label: string, signal?: AbortSignal): Promise<TwinGraph> {
  let files: string[];
  try {
    const { stdout } = await exec("git", ["-C", dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    files = stdout.split("\0").filter(Boolean);
  } catch { return analyzeLocal(dir, label, signal); }
  const tmp = await mkdtemp(path.join(tmpdir(), "twin-tree-"));
  try {
    for (const f of files) {
      if (f.startsWith(".git/") || path.isAbsolute(f) || f.split("/").includes("..")) continue;
      const from = path.join(dir, f);
      try {
        if ((await stat(from)).size > MAX_FILE_BYTES) continue;
        await mkdir(path.dirname(path.join(tmp, f)), { recursive: true });
        await copyFile(from, path.join(tmp, f));
      } catch { /* deleted since git listed it, a directory (submodule), unreadable: not part of the map */ }
    }
    return await analyzeLocal(tmp, label, signal);
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
