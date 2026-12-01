/**
 * Recognises an AI coding agent's footprint on the ONE webhook surface this app already reads (Y1/Y2) — never a
 * second integration per tool. A later agent just needs a new entry in `KNOWN_AGENTS`, or a maintainer can add its
 * account name to their own allow-list (`Persist.getAgentAllowlist`) without a deploy.
 */

export interface AgentMatch { name: string; confidence: "high" | "low" }

/** Matched against a commit's `Co-authored-by:` trailer and any author/sender login. First match wins. */
const KNOWN_AGENTS: { pattern: RegExp; name: string }[] = [
  { pattern: /claude/i, name: "Claude Code" },
  { pattern: /copilot/i, name: "GitHub Copilot" },
  { pattern: /cursor/i, name: "Cursor" },
  { pattern: /devin/i, name: "Devin" },
];

export interface AgentSignals {
  /** commit messages / PR body: scanned for a `Co-authored-by:` trailer */
  texts: string[];
  /** every account login this delivery names: commit author/committer, PR author, the delivery's sender */
  logins: string[];
  /** GitHub's own "this is a bot/App account" flag (sender.type/user.type === "Bot"), or a login ending "[bot]" */
  isBotAccount: boolean;
  /** PR labels, checked the same way a login is */
  labels: string[];
}

const CO_AUTHOR = /^co-authored-by:\s*(.+?)\s*<[^>]*>\s*$/gim;
const coAuthors = (texts: string[]): string[] => texts.flatMap((t) => [...t.matchAll(CO_AUTHOR)].map((m) => m[1].trim()));

/**
 * Who (if anyone) authored this. An allow-list match always wins (a maintainer's own, explicit say); then a
 * built-in known-agent pattern; then, only if the account itself is flagged as a bot/App with no name we recognise,
 * a generic "automated commit" at low confidence — never silently dropped, never a guess at WHICH tool it was.
 */
export function detectAgent(signals: AgentSignals, allowlist: readonly string[] = []): AgentMatch | null {
  const candidates = [...coAuthors(signals.texts), ...signals.logins, ...signals.labels];

  for (const c of candidates) {
    const hit = allowlist.find((a) => a.toLowerCase() === c.toLowerCase());
    if (hit) return { name: hit, confidence: "high" };
  }
  for (const c of candidates) {
    const known = KNOWN_AGENTS.find((k) => k.pattern.test(c));
    if (known) return { name: known.name, confidence: "high" };
  }
  if (signals.isBotAccount || signals.logins.some((l) => /\[bot\]$/i.test(l))) {
    return { name: "an automated commit", confidence: "low" };
  }
  return null;
}

const asString = (v: unknown): v is string => typeof v === "string";

/** Agent signals a `push` delivery carries: every commit's message and author/committer login, plus the delivery's own sender. */
export function pushAgentSignals(payload: unknown): AgentSignals {
  const p = payload as { commits?: unknown; sender?: { login?: unknown; type?: unknown } } | null;
  const texts: string[] = [];
  const logins = new Set<string>();
  for (const c of Array.isArray(p?.commits) ? p.commits : []) {
    const cm = c as { message?: unknown; author?: { username?: unknown }; committer?: { username?: unknown } };
    if (asString(cm.message)) texts.push(cm.message);
    if (asString(cm.author?.username)) logins.add(cm.author.username);
    if (asString(cm.committer?.username)) logins.add(cm.committer.username);
  }
  if (asString(p?.sender?.login)) logins.add(p.sender.login);
  return { texts, logins: [...logins], isBotAccount: p?.sender?.type === "Bot", labels: [] };
}

/** Agent signals a `pull_request` delivery carries: the PR's own body, author and labels, plus the delivery's sender. */
export function pullRequestAgentSignals(payload: unknown): AgentSignals {
  const p = payload as { pull_request?: { body?: unknown; user?: { login?: unknown; type?: unknown }; labels?: unknown }; sender?: { login?: unknown; type?: unknown } } | null;
  const texts: string[] = [];
  if (asString(p?.pull_request?.body)) texts.push(p.pull_request.body);
  const logins = new Set<string>();
  if (asString(p?.pull_request?.user?.login)) logins.add(p.pull_request!.user!.login as string);
  if (asString(p?.sender?.login)) logins.add(p.sender.login);
  const labels = (Array.isArray(p?.pull_request?.labels) ? p.pull_request.labels : [])
    .map((l) => (l as { name?: unknown })?.name)
    .filter(asString);
  const isBotAccount = p?.pull_request?.user?.type === "Bot" || p?.sender?.type === "Bot";
  return { texts, logins: [...logins], isBotAccount, labels };
}
