import { createHmac, timingSafeEqual } from "node:crypto";

/** Constant-time check of GitHub's `X-Hub-Signature-256` header against the raw request body. */
export function verifySignature(secret: string, rawBody: string, header: string | null): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"), "hex");
  const got = Buffer.from(header.slice(7), "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

const HANDLED = new Set(["workflow_run", "workflow_job", "deployment", "deployment_status", "check_run", "check_suite", "push", "pull_request"]);

/** Which repo's health a delivery might have changed. Null for events we ignore. */
export function repoOfEvent(event: string | null, payload: unknown): string | null {
  if (!event || !HANDLED.has(event)) return null;
  const full = (payload as { repository?: { full_name?: unknown } } | null)?.repository?.full_name;
  return typeof full === "string" && /^[\w.-]+\/[\w.-]+$/.test(full) ? full.toLowerCase() : null;
}

const ALL_ZEROS = "0".repeat(40);

export interface PushDiff { repo: string; sha: string; files: { added: string[]; removed: string[]; modified: string[] } }

/**
 * The files a push's own commits touched, only for a push that lands on the repository's default branch (a feature
 * branch moving does not change what is live). Null for anything else: a tag push, a branch delete (`after` is all
 * zeros), a different branch, or a payload missing what it needs. A file renamed, or edited then removed, within the
 * same push ends up counted once, by its final state.
 */
export function pushDiff(payload: unknown): PushDiff | null {
  const p = payload as { ref?: unknown; after?: unknown; repository?: { full_name?: unknown; default_branch?: unknown }; commits?: unknown } | null;
  const repo = typeof p?.repository?.full_name === "string" && /^[\w.-]+\/[\w.-]+$/.test(p.repository.full_name) ? p.repository.full_name.toLowerCase() : null;
  const branch = typeof p?.repository?.default_branch === "string" ? p.repository.default_branch : null;
  const sha = typeof p?.after === "string" ? p.after : null;
  if (!repo || !branch || !sha || sha === ALL_ZEROS || !/^[0-9a-f]{40}$/.test(sha) || p?.ref !== `refs/heads/${branch}`) return null;

  const added = new Set<string>(), removed = new Set<string>(), modified = new Set<string>();
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  for (const c of Array.isArray(p?.commits) ? p.commits : []) {
    const cm = c as { added?: unknown; removed?: unknown; modified?: unknown };
    for (const x of strings(cm.added)) added.add(x);
    for (const x of strings(cm.removed)) removed.add(x);
    for (const x of strings(cm.modified)) modified.add(x);
  }
  for (const x of removed) { added.delete(x); modified.delete(x); }
  for (const x of added) modified.delete(x);
  return { repo, sha, files: { added: [...added], removed: [...removed], modified: [...modified] } };
}
