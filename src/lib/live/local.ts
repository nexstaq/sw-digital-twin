import { stat } from "node:fs/promises";
import path from "node:path";
import { analyzeDirectory } from "@/lib/ingest/pipeline";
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
