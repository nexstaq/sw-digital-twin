import { createParsers } from "@/lib/ingest/parse";
import { parseProcess } from "@/lib/workspace/process";
import type { Workspace } from "@/lib/workspace/types";
import { detectBlocks, readQueueTriggers } from "./blocks";
import { loadProject, PROJECT_LIMITS } from "./project";
import { readShapes } from "./index";
import type { StoredContracts } from "./stored";
import type { Shape } from "./types";

const CODE = /\.(ts|tsx|mts|js|jsx|mjs)$/;
const SKIP = /(^|\/)(node_modules|\.next|dist|build|coverage|e2e|tests?|__tests__|__mocks__|fixtures?)\/|\.d\.ts$|\.(test|spec|stories)\./;
const OPENAPI = /(^|\/)(openapi|swagger)[^/]*\.(json|ya?ml)$/i;

export type ScanContracts = Omit<StoredContracts, "sha" | "createdAt">;

/**
 * Everything a scan knows about data crossing boundaries in one checked-out repository: its blocks (routes, calls, queues, events),
 * any OpenAPI documents, the queue triggers in vercel.json, and the processes declared in .twin/process.yml.
 * Reads files only through `read`; nothing is run.
 */
export async function scanContracts(files: string[], read: (p: string) => Promise<string | null>, workspace?: Workspace): Promise<ScanContracts> {
  const code = files.filter((f) => CODE.test(f) && !SKIP.test(f));
  // routes first, so the entry cap never costs the part that matters most
  const entries = [...code.filter((f) => /(^|\/)app\/(.+\/)?route\.[a-z]+$/.test(f)), ...code.filter((f) => !/(^|\/)app\/(.+\/)?route\.[a-z]+$/.test(f))];

  const parsers = await createParsers();
  try {
    const openapi: Shape[] = [];
    for (const f of files.filter((x) => OPENAPI.test(x) && !SKIP.test(x)).slice(0, 3)) {
      const text = await read(f);
      if (text) openapi.push(...(await readShapes({ path: f, text }, parsers)).shapes.filter((s) => s.source === "openapi"));
    }
    const vercel = await read("vercel.json");
    const lp = await loadProject(entries, read, parsers);
    try {
      const blocks = detectBlocks(lp.project, { openapi, triggers: vercel ? readQueueTriggers(vercel) : [] });
      const notes = [...lp.notes];
      if (files.some((f) => /(^|\/)vercel\.ts$/.test(f)) && !vercel) notes.push("vercel.ts was found but only vercel.json is read, so queue consumers may have no known topic.");
      const text = await read(".twin/process.yml");
      const p = text ? parseProcess(text, workspace) : { processes: [], problems: [], errors: [] };
      return { blocks: JSON.parse(JSON.stringify(blocks)), processes: p.processes, problems: [...p.errors, ...p.problems], notes };
    } finally { lp.dispose(); }
  } finally { parsers.dispose(); }
}

export const SCAN_ENTRY_CAP = PROJECT_LIMITS.entries;
