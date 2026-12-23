import path from "node:path";
import { langFor, type createParsers } from "@/lib/ingest/parse";
import { indexTs, type FileIdx, type Project } from "./ts";
import { LIMITS } from "./types";

type Parsers = Awaited<ReturnType<typeof createParsers>>;
type Tree = ReturnType<Parsers["parse"]>;

/** `files` bounds the files pulled in by imports; the entry files you ask for are always read, up to `entries`. */
export const PROJECT_LIMITS = { entries: 400, files: 60, hops: 4, reads: 1200 } as const;

export interface LoadedProject {
  project: Project;
  /** frees the parsed trees; call once when finished with `project` and anything read from it */
  dispose(): void;
  /** why some files were not followed, for a report that says what it did not look at */
  notes: string[];
}

const EXT = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];

/** a path inside the repo for an import specifier, or null for a package, an escape out of the repo, or anything odd */
function target(from: string, spec: string): string | null {
  if (spec.includes("\0")) return null;
  let base: string;
  if (spec.startsWith("./") || spec.startsWith("../")) base = path.posix.join(path.posix.dirname(from), spec);
  else if (spec.startsWith("@/")) base = path.posix.join("src", spec.slice(2));
  else return null;
  base = path.posix.normalize(base);
  return base.startsWith("..") || base.startsWith("/") ? null : base;
}

/**
 * Parse `entries` and the local files they import (and re-export from), a few hops deep, so a name can be followed to where it is declared.
 * `read` returns a file's text, or null when there is no such file. Nothing outside the repository is read, and packages are not followed.
 */
export async function loadProject(entries: string[], read: (p: string) => Promise<string | null>, parsers: Parsers): Promise<LoadedProject> {
  const files = new Map<string, FileIdx>();
  const trees: Tree[] = [];
  const notes: string[] = [];
  const text = new Map<string, string | null>();
  let reads = 0;
  const get = async (p: string): Promise<string | null> => {
    if (text.has(p)) return text.get(p)!;
    if (reads >= PROJECT_LIMITS.reads) { text.set(p, null); return null; }
    reads++;
    const t = await read(p).catch(() => null);
    text.set(p, t);
    return t;
  };
  const resolve = async (from: string, spec: string): Promise<string | null> => {
    const base = target(from, spec);
    if (!base) return null;
    const hasExt = EXT.some((e) => base.endsWith(e));
    const candidates = hasExt ? [base] : [...EXT.map((e) => base + e), ...EXT.map((e) => `${base}/index${e}`)];
    // a `.js` import of a `.ts` file is common in ESM TypeScript
    if (/\.m?jsx?$/.test(base)) candidates.push(base.replace(/\.m?jsx?$/, ".ts"), base.replace(/\.m?jsx?$/, ".tsx"));
    for (const c of candidates) if ((await get(c)) !== null) return c;
    return null;
  };

  const entrySet = new Set(entries.slice(0, PROJECT_LIMITS.entries).map((p) => path.posix.normalize(p)));
  if (entries.length > PROJECT_LIMITS.entries) notes.push(`Only the first ${PROJECT_LIMITS.entries} of ${entries.length} entry files were read.`);
  const queue: { p: string; hops: number }[] = [...entrySet].map((p) => ({ p, hops: 0 }));
  let followed = 0;
  let cappedFiles = false;
  while (queue.length) {
    const { p, hops } = queue.shift()!;
    if (files.has(p)) continue;
    if (!entrySet.has(p) && followed >= PROJECT_LIMITS.files) { cappedFiles = true; continue; }
    const lang = langFor(p);
    if (!lang || lang === "python") continue;
    const src = await get(p);
    if (src === null) continue;
    if (src.length > LIMITS.fileChars) { notes.push(`${p} is too large to read.`); continue; }
    let tree: Tree;
    try { tree = parsers.parse(lang, src); } catch { notes.push(`${p} could not be parsed.`); continue; }
    trees.push(tree);
    const idx = indexTs(p, tree.rootNode);
    files.set(p, idx);
    if (!entrySet.has(p)) followed++;
    const follow = async (spec: string): Promise<string | undefined> => {
      const r = await resolve(p, spec);
      if (r && hops < PROJECT_LIMITS.hops && !files.has(r)) queue.push({ p: r, hops: hops + 1 });
      return r ?? undefined;
    };
    for (const imp of idx.imports.values()) imp.path = await follow(imp.spec);
    for (const re of idx.reexports.values()) re.path = await follow(re.spec);
    for (const st of idx.stars) st.path = await follow(st.spec);
  }
  if (cappedFiles) notes.push(`Followed imports into ${PROJECT_LIMITS.files} files and stopped; names beyond them stay unresolved.`);
  if (reads >= PROJECT_LIMITS.reads) notes.push(`Stopped after ${PROJECT_LIMITS.reads} file reads.`);
  return { project: { files }, dispose: () => { for (const t of trees) t.delete(); trees.length = 0; }, notes };
}

/** an in-memory `read`, for tests and for callers that already hold the files */
export const readFrom = (files: Record<string, string>) => async (p: string): Promise<string | null> => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null);
