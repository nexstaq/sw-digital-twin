import { createParsers, langFor, type Parser } from "@/lib/ingest/parse";
import { readSchemaText } from "./schema";
import { readTs } from "./ts";
import { LIMITS, type Shape, type ShapeFile, type UnknownShape } from "./types";

export * from "./types";
export { loadProject, readFrom, PROJECT_LIMITS, type LoadedProject } from "./project";
export { detectBlocks, readQueueTriggers, parseUrl, routePathOf, MAX_BLOCKS, type Block, type BlockKind, type Contract, type DetectOptions, type QueueTrigger } from "./blocks";

type Parsers = Awaited<ReturnType<typeof createParsers>>;

/**
 * Every shape one file declares. TypeScript and JavaScript (interfaces, type aliases, zod schemas), OpenAPI, and JSON Schema, as JSON or YAML.
 * File text only: nothing is executed, imported or fetched. Pass `parsers` when reading many files so the grammars load once.
 */
export async function readShapes(file: { path: string; text: string; repo?: string }, parsers?: Parsers): Promise<ShapeFile> {
  const { path, text } = file;
  if (text.length > LIMITS.fileChars) return { shapes: [], unreadable: `file is larger than ${LIMITS.fileChars.toLocaleString()} characters` };
  const stamp = (r: ShapeFile): ShapeFile => (file.repo ? { ...r, shapes: r.shapes.map((s) => ({ ...s, evidence: { ...s.evidence, repo: file.repo } })) } : r);

  if (/\.(json|ya?ml)$/i.test(path)) return stamp(readSchemaText(path, text));
  const lang = langFor(path);
  if (!lang || lang === "python") return { shapes: [], unreadable: "not a file type shapes are read from" };

  const own = parsers ?? (await createParsers());
  let tree: ReturnType<Parser["parse"]> | null = null;
  try {
    tree = own.parse(lang === "javascript" ? "javascript" : lang, text);
    return stamp(readTs(path, tree.rootNode));
  } catch (e) {
    return { shapes: [], unreadable: `could not be parsed${e instanceof Error ? `: ${e.message.split("\n")[0]}` : ""}` };
  } finally {
    tree?.delete();
    if (!parsers) own.dispose();
  }
}

/** one shape by name, or the reason there is none. Never a guess. */
export function findShape(file: ShapeFile, name: string, path?: string): Shape | UnknownShape {
  if (file.unreadable) return { unknown: true, reason: `${path ?? "file"} ${file.unreadable}` };
  const hit = file.shapes.find((s) => s.name === name);
  return hit ?? { unknown: true, reason: `No shape named "${name}" was found${path ? ` in ${path}` : ""}.` };
}

export const isUnknown = (x: Shape | UnknownShape): x is UnknownShape => "unknown" in x;
export { compareShapes, type Comparison, type Diff, type DiffKind, type Verdict } from "./compare";
export { pairHandoffs, applyDecisions, decisionFor, handoffId, pathMatches, type HandoffCheck, type Check, type Review, type Unmatched, type Endpoint, type RepoBlocks } from "./pair";
