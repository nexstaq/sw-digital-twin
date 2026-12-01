import type { DiffFiles } from "@/lib/security/incremental";

const apiBase = () => (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");
const ACTIONS = new Set(["opened", "synchronize", "reopened"]);

export interface PrEvent { repo: string; number: number; sha: string }

/**
 * Which PR a `pull_request` delivery is about, only for the actions that mean "the diff might have changed"
 * (opened, synchronize, reopened — never closed/labeled/assigned/etc). Null for anything else, including a
 * payload missing what it needs.
 */
export function prEvent(payload: unknown): PrEvent | null {
  const p = payload as { action?: unknown; number?: unknown; pull_request?: { head?: { sha?: unknown } }; repository?: { full_name?: unknown } } | null;
  if (typeof p?.action !== "string" || !ACTIONS.has(p.action)) return null;
  const repo = typeof p?.repository?.full_name === "string" && /^[\w.-]+\/[\w.-]+$/.test(p.repository.full_name) ? p.repository.full_name.toLowerCase() : null;
  const sha = typeof p?.pull_request?.head?.sha === "string" ? p.pull_request.head.sha : null;
  const number = typeof p?.number === "number" && Number.isInteger(p.number) && p.number > 0 ? p.number : null;
  if (!repo || !sha || !/^[0-9a-f]{40}$/.test(sha) || !number) return null;
  return { repo, number, sha };
}

/**
 * The files a PR's current diff touches, read from GitHub's own compare, not trusted from the webhook payload
 * (`pull_request` deliveries carry no file list, unlike `push`). One page only (up to 100 files): a PR larger than
 * that is rare enough, and falling back to a full scan for it is a safe, honest degradation, not a silent gap.
 */
export async function prFiles(repo: string, number: number, token: string | undefined, f: typeof fetch = fetch): Promise<DiffFiles> {
  const empty: DiffFiles = { added: [], removed: [], modified: [] };
  if (!token) return empty;
  const res = await f(`${apiBase()}/repos/${repo}/pulls/${number}/files?per_page=100`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "sw-digital-twin", "x-github-api-version": "2022-11-28", authorization: `Bearer ${token}` },
  });
  if (!res.ok) return empty;
  const files = (await res.json()) as { filename: string; status: string; previous_filename?: string }[];
  const added: string[] = [], removed: string[] = [], modified: string[] = [];
  for (const file of Array.isArray(files) ? files : []) {
    if (file.status === "removed") removed.push(file.filename);
    else if (file.status === "added") added.push(file.filename);
    else modified.push(file.filename); // modified, changed, renamed, copied: all re-analyzed at their current path
    if (file.status === "renamed" && file.previous_filename) removed.push(file.previous_filename);
  }
  return { added, removed, modified };
}
