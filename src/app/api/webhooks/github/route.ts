import { poke } from "@/lib/github/bus";
import { tokenFor } from "@/lib/github/app";
import { pushDiff, repoOfEvent, verifySignature } from "@/lib/github/webhook";
import { runIncrementalScan } from "@/lib/security/incremental";

// generous enough for an incremental scan's clone + re-analyze of a small diff (see src/lib/security/incremental.ts);
// a slow delivery here is a cosmetic timeout in GitHub's own UI, never a failed scan: the work still finishes and is stored.
export const maxDuration = 100;

/** GitHub App / repo webhook receiver. Verifies the signature, then tells live streams to refresh. Holds no state itself
 * beyond re-triggering the incremental scan a `push` to the default branch can start (src/lib/security/incremental.ts). */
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

  let incremental: { ran: boolean; error?: string } = { ran: false };
  if (event === "push") {
    const diff = pushDiff(payload);
    const touched = diff && diff.files.added.length + diff.files.removed.length + diff.files.modified.length;
    if (diff && touched) {
      try { incremental = { ran: !!(await runIncrementalScan({ repo: diff.repo, sha: diff.sha, token: await tokenFor(diff.repo), files: diff.files })) };
      } catch (e) { incremental = { ran: false, error: e instanceof Error ? e.message : "The incremental scan failed." }; }
    }
  }
  return Response.json({ ok: true, repo, incremental }, { status: 202 });
}
