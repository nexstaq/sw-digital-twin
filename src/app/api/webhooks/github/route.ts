import { appOrigin } from "@/lib/auth/origin";
import { detectAgent, pullRequestAgentSignals, pushAgentSignals } from "@/lib/github/agent";
import { poke } from "@/lib/github/bus";
import { tokenFor } from "@/lib/github/app";
import { upsertCheckRun, upsertPrComment } from "@/lib/github/checks";
import { prEvent, prFiles } from "@/lib/github/pull-request";
import { pushDiff, repoOfEvent, verifySignature } from "@/lib/github/webhook";
import { persist } from "@/lib/persist";
import { buildTriageEvent } from "@/lib/security/activity";
import { DEFAULT_GATE_POLICY, evaluateGate } from "@/lib/security/gate";
import { runIncrementalScan, type IncrementalResult } from "@/lib/security/incremental";

// generous enough for an incremental scan's clone + re-analyze of a small diff (see src/lib/security/incremental.ts);
// a slow delivery here is a cosmetic timeout in GitHub's own UI, never a failed scan: the work still finishes and is stored.
export const maxDuration = 100;

/**
 * GitHub App / repo webhook receiver. Verifies the signature, then tells live streams to refresh. Two things can
 * also happen, both from `src/lib/security/incremental.ts`:
 *  - a `push` to the default branch re-analyzes the files it touched, persists the result as the repo's current
 *    findings, and posts (or updates) a check run on that commit;
 *  - a `pull_request` opened/synchronized/reopened re-analyzes the PR's own current diff WITHOUT persisting it (the
 *    branch is speculative, never main's record of truth), posts a check run on its head commit, and — only when
 *    something new was found — a comment on the PR, never a second one for the same PR (`upsertPrComment`).
 * Either way, this never blocks a merge: the check conclusion is "neutral" at most, not "failure" (that is Z1's job,
 * opt-in, not shipped).
 */
export async function POST(req: Request) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "Webhook receiver is not configured." }, { status: 503 });

  const raw = await req.text();
  if (!verifySignature(secret, raw, req.headers.get("x-hub-signature-256"))) {
    return Response.json({ error: "Bad signature." }, { status: 401 });
  }

  const event = req.headers.get("x-github-event");
  if (event === "ping") return Response.json({ ok: true, pong: true });

  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return Response.json({ error: "Invalid JSON." }, { status: 400 }); }

  const repo = repoOfEvent(event, payload);
  if (!repo) return Response.json({ ok: true, ignored: true }, { status: 202 });
  poke(repo);

  const origin = appOrigin(req);
  let incremental: { ran: boolean; error?: string } = { ran: false };
  try {
    if (event === "push") {
      const diff = pushDiff(payload);
      const touched = diff && diff.files.added.length + diff.files.removed.length + diff.files.modified.length;
      if (diff && touched) {
        const token = await tokenFor(diff.repo);
        const result = await runIncrementalScan({ repo: diff.repo, sha: diff.sha, token, files: diff.files });
        incremental = { ran: !!result };
        await upsertCheckRun({ repo: diff.repo, sha: diff.sha, token, appOrigin: origin, report: result });
        if (result) {
          const agent = detectAgent(pushAgentSignals(payload), await persist().getAgentAllowlist(diff.repo));
          await persist().putTriageEvent(diff.repo, buildTriageEvent({ kind: "push", agent }, result));
          poke(diff.repo);
        }
      }
    } else if (event === "pull_request") {
      const pr = prEvent(payload);
      if (pr) {
        const token = await tokenFor(pr.repo);
        const files = await prFiles(pr.repo, pr.number, token);
        const touched = files.added.length + files.removed.length + files.modified.length;
        let result: IncrementalResult | null = null;
        if (touched) result = await runIncrementalScan({ repo: pr.repo, sha: pr.sha, token, files, persist: false });
        incremental = { ran: !!result };
        const agent = result ? detectAgent(pullRequestAgentSignals(payload), await persist().getAgentAllowlist(pr.repo)) : null;
        let gate: { blocked: boolean; reason?: string; overriddenBy?: string } | null = null;
        if (result) {
          const policy = (await persist().getGatePolicy(pr.repo)) ?? DEFAULT_GATE_POLICY;
          const verdict = evaluateGate(policy, !!agent, result);
          const override = (await persist().getGateOverrides(pr.repo))[String(pr.number)];
          const overridden = !!override && override.sha === pr.sha;
          gate = verdict.blocked ? { blocked: true, reason: verdict.reason, ...(overridden ? { overriddenBy: override!.approvedBy } : {}) } : null;
        }
        await upsertCheckRun({ repo: pr.repo, sha: pr.sha, token, appOrigin: origin, report: result, gate });
        await upsertPrComment({ repo: pr.repo, prNumber: pr.number, token, appOrigin: origin, report: result, gate });
        if (result) {
          await persist().putTriageEvent(pr.repo, buildTriageEvent({ kind: "pull_request", prNumber: pr.number, agent, gate: gate ? { blocked: gate.blocked, reason: gate.reason } : null }, result));
          poke(pr.repo);
        }
      }
    }
  } catch (e) { incremental = { ran: false, error: e instanceof Error ? e.message : "The incremental scan failed." }; }
  return Response.json({ ok: true, repo, incremental }, { status: 202 });
}
