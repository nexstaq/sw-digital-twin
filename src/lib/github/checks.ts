import type { SecurityTriage } from "@/lib/security/triage";
import type { Finding } from "@/lib/security/types";

const apiBase = () => (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");
const CHECK_NAME = "Mission Control / Triage";
/** Marks a comment as ours, so a later run updates it in place instead of piling up a new one every push. */
const MARKER = "<!-- mission-control-triage: do not edit below this line -->";

export interface TriageReport { newOrChanged: Finding[]; fixed: string[]; triage: SecurityTriage }

/** A finding's own title, as a markdown code span: never interpreted as markdown structure, whatever an imported report's text contains. */
const code = (s: string) => `\`${s.replace(/`/g, "'").slice(0, 200)}\``;

/**
 * The same text for the check's own output and the PR comment. Only cites what Y0's triage already computed: a
 * finding's title, severity, its own already-written reason, and the attack path's own plain-English facts. Never
 * source, a patch, or a secret value — those stay behind the Triage page's own push-access check.
 */
export function renderTriageSummary(repo: string, appOrigin: string, r: TriageReport | null): string {
  const link = `${appOrigin.replace(/\/$/, "")}/triage?repo=${encodeURIComponent(repo)}`;
  if (!r || r.newOrChanged.length === 0) {
    const fixedLine = r?.fixed.length ? `${r.fixed.length} finding${r.fixed.length === 1 ? "" : "s"} fixed since the last scan. ` : "";
    return `${fixedLine}No new security findings on the files this change touched.\n\n[Open in Triage](${link})`;
  }
  const newIds = new Set(r.newOrChanged.map((f) => f.id));
  const lines = [`**${r.newOrChanged.length} new finding${r.newOrChanged.length === 1 ? "" : "s"}**${r.fixed.length ? `, ${r.fixed.length} fixed` : ""} since the last scan.`, ""];
  const chainedIds = new Set<string>();
  for (const c of r.triage.chains) {
    const rows = c.rows.filter((row) => newIds.has(row.finding.id));
    if (!rows.length) continue;
    for (const row of rows) chainedIds.add(row.finding.id);
    lines.push(`- **${c.path.facts[0] ?? "Attack chain"}**`);
    for (const row of rows) lines.push(`  - ${code(row.finding.title)} (${row.finding.severity}) — ${row.reasons[0]}`);
  }
  const standalone = r.newOrChanged.filter((f) => !chainedIds.has(f.id));
  if (standalone.length) {
    lines.push("- **Not on a known attack chain**");
    for (const f of standalone) lines.push(`  - ${code(f.title)} (${f.severity})`);
  }
  lines.push("", `[Open in Triage](${link}) for the full detail.`, "", MARKER);
  return lines.join("\n");
}

const headers = (token: string) => ({ accept: "application/vnd.github+json", "user-agent": "sw-digital-twin", "x-github-api-version": "2022-11-28", authorization: `Bearer ${token}` });

/**
 * Creates or updates the one check run for this sha (never a second one for a redelivered event): success if
 * nothing new, neutral (never a blocking status — that is Z1's job, opt-in) if something is. Does nothing without a
 * token: a repo this app has no installation token for gets no check, rather than a confusing failed one.
 */
export async function upsertCheckRun(o: { repo: string; sha: string; token: string | undefined; appOrigin: string; report: TriageReport | null }, f: typeof fetch = fetch): Promise<void> {
  if (!o.token) return;
  const h = headers(o.token);
  const base = `${apiBase()}/repos/${o.repo}`;
  const hasNew = !!o.report?.newOrChanged.length;
  const body = JSON.stringify({
    name: CHECK_NAME, head_sha: o.sha, status: "completed", conclusion: hasNew ? "neutral" : "success",
    output: { title: hasNew ? `${o.report!.newOrChanged.length} new finding${o.report!.newOrChanged.length === 1 ? "" : "s"}` : "No new findings", summary: renderTriageSummary(o.repo, o.appOrigin, o.report) },
  });
  const existing = await f(`${base}/commits/${o.sha}/check-runs?check_name=${encodeURIComponent(CHECK_NAME)}`, { headers: h });
  const found = existing.ok ? ((await existing.json()) as { check_runs?: { id: number }[] }).check_runs?.[0] : undefined;
  await (found
    ? f(`${base}/check-runs/${found.id}`, { method: "PATCH", headers: { ...h, "content-type": "application/json" }, body })
    : f(`${base}/check-runs`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body }));
}

/**
 * Only when there is something new to say: creates the one PR comment reporting it, or updates that same comment
 * (found by its marker) on a later push instead of leaving a trail of duplicates. A PR with nothing new, or that
 * already has no new findings again, is left exactly as it is: this never deletes or retracts a comment.
 */
export async function upsertPrComment(o: { repo: string; prNumber: number; token: string | undefined; appOrigin: string; report: TriageReport | null }, f: typeof fetch = fetch): Promise<void> {
  if (!o.token || !o.report?.newOrChanged.length) return;
  const h = headers(o.token);
  const base = `${apiBase()}/repos/${o.repo}`;
  const body = JSON.stringify({ body: renderTriageSummary(o.repo, o.appOrigin, o.report) });
  const list = await f(`${base}/issues/${o.prNumber}/comments?per_page=100`, { headers: h });
  const comments = list.ok ? ((await list.json()) as { id: number; body?: string }[]) : [];
  const mine = comments.find((c) => c.body?.includes(MARKER));
  await (mine
    ? f(`${base}/issues/comments/${mine.id}`, { method: "PATCH", headers: { ...h, "content-type": "application/json" }, body })
    : f(`${base}/issues/${o.prNumber}/comments`, { method: "POST", headers: { ...h, "content-type": "application/json" }, body }));
}
