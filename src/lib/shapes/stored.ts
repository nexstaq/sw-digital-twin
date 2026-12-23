import type { Block } from "./blocks";
import type { Process } from "@/lib/workspace/process";

/**
 * What a scan found about the data that crosses boundaries, kept per repository for its latest commit. Names and types only, never source
 * and never sample data; each shape cites the file and line it was read from.
 */
export interface StoredContracts {
  sha: string;
  createdAt: number;
  blocks: Block[];
  /** processes declared in .twin/process.yml (only the home repository of a workspace has one) */
  processes: Process[];
  /** things wrong with the process file that did not stop it being read */
  problems: string[];
  /** what the reader did not look at, and why */
  notes: string[];
  /** tracing libraries named in package.json (only when there is one); empty means none, so traces cannot come from this repository */
  tracing?: { otel: string[] };
}

/** a repository's blocks can be large; past this many characters of JSON the rest are dropped and the notes say so */
export const MAX_STORED_CHARS = 3_000_000;

export function fitStored(c: StoredContracts): StoredContracts {
  if (JSON.stringify(c).length <= MAX_STORED_CHARS) return c;
  const blocks = [...c.blocks];
  while (blocks.length > 1 && JSON.stringify({ ...c, blocks }).length > MAX_STORED_CHARS) blocks.length = Math.floor(blocks.length * 0.8);
  return { ...c, blocks, notes: [...c.notes, `Only the first ${blocks.length} of ${c.blocks.length} blocks were kept, to stay within the storage limit.`] };
}
